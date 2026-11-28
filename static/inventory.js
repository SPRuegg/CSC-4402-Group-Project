(() => {
  const find = id => document.getElementById(id);
  const section = find('inventory-section');
  const message = find('inventory-message');
  const categoryForm = find('category-form');
  const vehicleForm = find('vehicle-form');
  const availabilityForm = find('availability-form');

  const search = find('vehicle-search');
  const categoryFilter = find('vehicle-category-filter');
  const extraFilters = find('vehicle-extra-filters');
  const filterToggle = find('toggle-vehicle-filters');
  const matchToggle = find('vehicle-match-start');
  const filterNames = ['make', 'model', 'year', 'vin', 'registration', 'odometer'];
  const filterInputs = filterNames.slice(1).map(name => find(`vehicle-filter-${name}`));
  let filtersExpanded = false;
  let matchFromStart = false;

  function readFilters(text) {
    if (!text.trim()) return filterNames.map(() => '');
    const values = filterNames.map(() => '');
    const pattern = /\s*(make|model|year|vin|registration|odometer)\s*:\s*("(?:\\.|[^"\\])*")\s*(,|$)/giy;
    let position = 0;
    while (position < text.length) {
      pattern.lastIndex = position;
      const match = pattern.exec(text);
      if (!match) return null;
      try { values[filterNames.indexOf(match[1].toLowerCase())] = JSON.parse(match[2]); }
      catch { return null; }
      position = pattern.lastIndex;
      if (match[3] === ',' && !text.slice(position).trim()) return null;
    }
    return values;
  }

  function matches(value, query) {
    const text = String(value).toLowerCase();
    return matchFromStart ? text.startsWith(query) : text.includes(query);
  }

  function filteredVehicles() {
    const criteria = filtersExpanded ? [search.value, ...filterInputs.map(input => input.value)] : readFilters(search.value);
    return vehicleRecords.filter(vehicle => {
      if (categoryFilter.value && String(vehicle.category_id) !== categoryFilter.value) return false;
      const values = [vehicle.make, vehicle.model, vehicle.model_year, vehicle.vin, vehicle.registration_no, vehicle.odometer_km];
      if (criteria === null) return values.some(value => matches(value, search.value.trim().toLowerCase()));
      return criteria.every((query, index) => matches(values[index], query.trim().toLowerCase()));
    });
  }

  function resetVehiclePage() { vehiclePage = 1; render(); }
  search.addEventListener('input', resetVehiclePage);
  filterInputs.forEach(input => input.addEventListener('input', resetVehiclePage));
  categoryFilter.addEventListener('change', resetVehiclePage);
  filterToggle.addEventListener('click', () => {
    if (filtersExpanded) {
      search.value = [search.value, ...filterInputs.map(input => input.value)]
        .map((value, index) => value.trim() ? `${filterNames[index]}: ${JSON.stringify(value.trim())}` : '')
        .filter(Boolean).join(', ');
    } else {
      const values = readFilters(search.value) ?? [search.value, '', '', '', '', ''];
      [search, ...filterInputs].forEach((input, index) => { input.value = values[index]; });
    }
    filtersExpanded = !filtersExpanded;
    extraFilters.classList.toggle('expanded', filtersExpanded);
    extraFilters.inert = !filtersExpanded;
    extraFilters.setAttribute('aria-hidden', String(!filtersExpanded));
    filterToggle.setAttribute('aria-expanded', String(filtersExpanded));
    filterToggle.textContent = filtersExpanded ? 'Collapse filters' : 'Expand filters';
    find('vehicle-search-label').textContent = filtersExpanded ? 'Make' : 'Search vehicles';
    search.placeholder = filtersExpanded ? 'Make' : 'Make, model, year, VIN, registration, or odometer';
    resetVehiclePage();
  });
  matchToggle.addEventListener('click', () => {
    matchFromStart = !matchFromStart;
    matchToggle.setAttribute('aria-pressed', String(matchFromStart));
    resetVehiclePage();
  });
  find('clear-vehicle-filters').addEventListener('click', () => {
    [search, ...filterInputs].forEach(input => { input.value = ''; });
    categoryFilter.value = '';
    resetVehiclePage();
    search.focus();
  });

  let categoryRecords = [];
  let vehicleRecords = [];
  let editingCategoryId = null;
  let editingVehicleId = null;
  let availabilityVehicleId = null;
  let busy = false;
  const pageSize = 15;
  let categoryPage = 1;
  let vehiclePage = 1;
  let categoryPages = 1;
  let vehiclePages = 1;

  function updatePageButtons() {
    for (const [name, page, pages] of [
      ['category', categoryPage, categoryPages], ['vehicle', vehiclePage, vehiclePages],
    ]) {
      find(`${name}-prev-page`).disabled = busy || page <= 1;
      find(`${name}-next-page`).disabled = busy || page >= pages;
      find(`${name}-page-info`).textContent = `Page ${page} of ${pages}`;
    }
  }

  for (const name of ['category', 'vehicle']) {
    for (const [direction, delta] of [['prev', -1], ['next', 1]]) {
      find(`${name}-${direction}-page`).addEventListener('click', () => {
        if (busy) return;
        if (name === 'category') categoryPage = Math.max(1, Math.min(categoryPages, categoryPage + delta));
        else vehiclePage = Math.max(1, Math.min(vehiclePages, vehiclePage + delta));
        render();
      });
    }
  }

  async function api(path, options = {}) {
    let response;

    try {
      response = await fetch(`/api${path}`, options);
    } catch {
      throw new Error('Cannot connect. Check that Flask is running.');
    }

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      throw new Error(data?.error || 'The request failed.');
    }

    if (!data) {
      throw new Error('The server returned an unexpected response.');
    }

    return data;
  }

  function jsonOptions(method, data) {
    return {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    };
  }

  function rateText(cents) {
    const value = BigInt(cents);
    return `${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
  }

  function parseRate(value) {
    const text = value.trim();

    if (!/^\d+(\.\d{1,2})?$/.test(text)) {
      throw new Error(
        'Enter a positive daily rate with at most two decimal places.'
      );
    }

    const [dollars, fraction = ''] = text.split('.');
    const cents = BigInt(dollars) * 100n
      + BigInt(fraction.padEnd(2, '0'));

    if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Daily rate is outside the supported range.');
    }

    return Number(cents);
  }

  function integerValue(form, name, label) {
    const text = form.elements.namedItem(name).value.trim();

    if (!/^\d+$/.test(text)) {
      throw new Error(`${label} must be a nonnegative whole number.`);
    }

    const value = Number(text);

    if (!Number.isSafeInteger(value)) {
      throw new Error(`${label} is outside the supported range.`);
    }

    return value;
  }

  async function run(action, errorTarget = message) {
    if (busy) return;

    busy = true;
    errorTarget.textContent = '';

    const buttons = [...section.querySelectorAll('button')];
    const previousStates = buttons.map(button => button.disabled);
    buttons.forEach(button => { button.disabled = true; });

    try {
      await action();
    } catch (error) {
      errorTarget.textContent = error.message;
    } finally {
      buttons.forEach((button, index) => {
        button.disabled = previousStates[index];
      });
      busy = false;
      updatePageButtons();
    }
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = String(value);
    row.append(cell);
    return cell;
  }

  function actionButton(cell, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', action);
    cell.append(button);
  }

  function emptyRow(body, columnCount, text) {
    const row = document.createElement('tr');
    const cell = addCell(row, text);
    cell.colSpan = columnCount;
    body.append(row);
  }

  function render() {
    const categoryRows = find('category-rows');
    const vehicleRows = find('vehicle-rows');
    categoryRows.replaceChildren();
    vehicleRows.replaceChildren();

    categoryPages = Math.max(1, Math.ceil(categoryRecords.length / pageSize));
    categoryPage = Math.min(categoryPage, categoryPages);
    find('category-pagination').hidden = categoryPages <= 1;
    const categoryStart = (categoryPage - 1) * pageSize;
    for (const category of categoryRecords.slice(categoryStart, categoryStart + pageSize)) {
      const row = document.createElement('tr');
      addCell(row, category.category_name);
      addCell(row, `$${rateText(category.standard_daily_rate_cents)}`);

      const actions = addCell(row, '');
      actions.className = 'row-actions';
      actionButton(actions, 'Edit', () => openCategory(category));
      actionButton(actions, 'Delete', () => {
        removeRecord(
          'categories',
          category.category_id,
          category.category_name
        );
      });

      categoryRows.append(row);
    }

    const visibleVehicles = filteredVehicles();
    vehiclePages = Math.max(1, Math.ceil(visibleVehicles.length / pageSize));
    vehiclePage = Math.min(vehiclePage, vehiclePages);
    find('vehicle-pagination').hidden = vehiclePages <= 1;
    const vehicleStart = (vehiclePage - 1) * pageSize;
    for (const vehicle of visibleVehicles.slice(vehicleStart, vehicleStart + pageSize)) {
      const row = document.createElement('tr');
      addCell(
        row,
        `${vehicle.model_year} ${vehicle.make} ${vehicle.model}`
      );
      addCell(row, vehicle.category_name);
      addCell(row, vehicle.vin);
      addCell(row, vehicle.registration_no);
      addCell(row, vehicle.odometer_km);

      const actions = addCell(row, '');
      actions.className = 'row-actions';
      actionButton(actions, 'Edit', () => openVehicle(vehicle));
      actionButton(actions, 'Delete', () => {
        removeRecord('vehicles', vehicle.vehicle_id, vehicle.registration_no);
      });
      actionButton(actions, 'Availability', () => {
        openAvailability(vehicle);
      });

      vehicleRows.append(row);
    }

    if (!categoryRecords.length) {
      emptyRow(categoryRows, 3, 'No categories yet. Add a category first.');
    }

    find('vehicle-search-status').textContent = visibleVehicles.length
      ? `Showing ${vehicleStart + 1}–${Math.min(vehicleStart + pageSize, visibleVehicles.length)} of ${visibleVehicles.length} vehicles`
      : 'No matching vehicles.';
    updatePageButtons();
    if (!visibleVehicles.length) {
      emptyRow(vehicleRows, 6, vehicleRecords.length ? 'No matching vehicles.' : 'No vehicles yet.');
    }
  }

  async function loadInventory() {
    const [categories, vehicles] = await Promise.all([
      api('/categories'),
      api('/vehicles'),
    ]);

    categoryRecords = categories.categories;
    const selectedCategory = categoryFilter.value;
    categoryFilter.replaceChildren(new Option('All categories', ''));
    for (const category of categoryRecords) {
      categoryFilter.add(new Option(category.category_name, String(category.category_id)));
    }
    if (categoryRecords.some(category => String(category.category_id) === selectedCategory)) {
      categoryFilter.value = selectedCategory;
    }
    vehicleRecords = vehicles.vehicles;
    render();
  }

  function openCategory(category = null) {
    if (busy) return;

    editingCategoryId = category?.category_id ?? null;
    categoryForm.reset();
    find('category-form-error').textContent = '';
    find('category-editor-heading').textContent =
      category ? 'Edit category' : 'Add category';

    if (category) {
      categoryForm.elements.namedItem('category_name').value =
        category.category_name;
      categoryForm.elements.namedItem('daily_rate').value =
        rateText(category.standard_daily_rate_cents);
    }

    find('category-editor').showModal();
  }

  function openVehicle(vehicle = null) {
    if (busy) return;

    if (!categoryRecords.length) {
      message.textContent = 'Add a category before adding a vehicle.';
      return;
    }

    editingVehicleId = vehicle?.vehicle_id ?? null;
    vehicleForm.reset();
    find('vehicle-form-error').textContent = '';
    find('vehicle-editor-heading').textContent =
      vehicle ? 'Edit vehicle' : 'Add vehicle';

    const select = vehicleForm.elements.namedItem('category_id');
    select.replaceChildren();

    for (const category of categoryRecords) {
      select.add(new Option(
        category.category_name,
        String(category.category_id)
      ));
    }

    if (vehicle) {
      for (const field of [
        'category_id', 'vin', 'registration_no',
        'make', 'model', 'model_year', 'odometer_km',
      ]) {
        vehicleForm.elements.namedItem(field).value = vehicle[field];
      }
    } else {
      vehicleForm.elements.namedItem('odometer_km').value = '0';
    }

    find('vehicle-editor').showModal();
  }

  async function refreshAfterSave(text) {
    message.textContent = text;

    try {
      await loadInventory();
    } catch (error) {
      message.textContent =
        `${text} Refresh failed: ${error.message} Click Refresh to retry.`;
    }
  }

  categoryForm.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      const data = {
        category_name:
          categoryForm.elements.namedItem('category_name').value.trim(),
        standard_daily_rate_cents:
          parseRate(categoryForm.elements.namedItem('daily_rate').value),
      };

      const path = editingCategoryId === null
        ? '/categories'
        : `/categories/${editingCategoryId}`;

      const result = await api(
        path,
        jsonOptions(editingCategoryId === null ? 'POST' : 'PUT', data)
      );

      find('category-editor').close();
      await refreshAfterSave(result.message);
    }, find('category-form-error'));
  });

  vehicleForm.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      const data = {};

      for (const field of ['vin', 'registration_no', 'make', 'model']) {
        data[field] = vehicleForm.elements.namedItem(field).value.trim();
      }

      data.category_id = integerValue(vehicleForm, 'category_id', 'Category');
      data.model_year = integerValue(vehicleForm, 'model_year', 'Model year');
      data.odometer_km = integerValue(vehicleForm, 'odometer_km', 'Odometer');

      const path = editingVehicleId === null
        ? '/vehicles'
        : `/vehicles/${editingVehicleId}`;

      const result = await api(
        path,
        jsonOptions(editingVehicleId === null ? 'POST' : 'PUT', data)
      );

      find('vehicle-editor').close();
      await refreshAfterSave(result.message);
    }, find('vehicle-form-error'));
  });

  function removeRecord(resource, id, label) {
    if (busy || !window.confirm(`Delete "${label}"?`)) return;

    run(async () => {
      const result = await api(`/${resource}/${id}`, { method: 'DELETE' });
      await refreshAfterSave(result.message);
    });
  }

  function openAvailability(vehicle) {
    if (busy) return;

    availabilityVehicleId = vehicle.vehicle_id;
    availabilityForm.reset();
    find('availability-result').textContent = '';
    find('availability-heading').textContent =
      `Availability: ${vehicle.registration_no}`;
    find('availability-editor').showModal();
  }

  function timestamp(value) {
    const normalized = value.replace('T', ' ');
    return normalized.length === 16 ? `${normalized}:00` : normalized;
  }

  availabilityForm.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      const query = new URLSearchParams({
        pickup_at: timestamp(
          availabilityForm.elements.namedItem('pickup_at').value
        ),
        due_at: timestamp(
          availabilityForm.elements.namedItem('due_at').value
        ),
      });

      const result = await api(
        `/vehicles/${availabilityVehicleId}/availability?${query}`
      );
      const availability = result.availability;
      const notes = [];

      if (availability.available_for_reservation) {
        notes.push('No rental conflicts for the selected period.');
      } else {
        notes.push(
          'Conflicting rental IDs: '
          + availability.conflicting_rental_ids.join(', ') + '.'
        );
      }

      if (availability.other_active_rental_id !== null) {
        notes.push(
          `Rental ${availability.other_active_rental_id} is still active. `
          + 'Pickup is blocked until it is completed.'
        );
      }

      if (availability.unfinished_maintenance_id !== null) {
        notes.push(
          'Unfinished maintenance blocks pickup until completed.'
        );
      }

      notes.push('Availability must be rechecked at pickup.');
      find('availability-result').textContent = notes.join(' ');
    }, find('availability-result'));
  });

  find('add-category').addEventListener('click', () => openCategory());
  find('add-vehicle').addEventListener('click', () => openVehicle());
  find('refresh-inventory').addEventListener('click', () => {
    run(loadInventory);
  });

  for (const [buttonId, dialogId] of [
    ['cancel-category', 'category-editor'],
    ['cancel-vehicle', 'vehicle-editor'],
    ['close-availability', 'availability-editor'],
  ]) {
    find(buttonId).addEventListener('click', () => {
      if (!busy) find(dialogId).close();
    });

    find(dialogId).addEventListener('cancel', event => {
      if (busy) event.preventDefault();
    });
  }

  run(loadInventory);
})();
