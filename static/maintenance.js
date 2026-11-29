(() => {
  const find = id => document.getElementById(id);
  const section = find('maintenance-section');
  const form = find('maintenance-form');
  const editor = find('maintenance-editor');
  const completeForm = find('complete-form');
  const completeEditor = find('complete-editor');
  const message = find('maintenance-message');
  const formError = find('maintenance-form-error');
  const completeError = find('complete-form-error');
  const search = find('maintenance-search');
  const statusFilter = find('maintenance-status');

  const extraFilters = find('maintenance-extra-filters');
  const filterToggle = find('toggle-maintenance-filters');
  const matchStartToggle = find('maintenance-match-start');
  // "any" keeps the meaning of a plain, all-field search while expanded.
  const filterNames = ['id', 'any', 'vehicle', 'registration', 'service'];
  const ANY = filterNames.indexOf('any');
  const filterInputs = filterNames.slice(1)
    .map(name => find(`maintenance-filter-${name}`));
  let filtersExpanded = false;
  let matchFromStart = false;

  let records = [];
  let vehicles = [];
  let blockedVehicles = new Map();
  let completingId = null;
  let busy = false;
  let page = 1;
  let pages = 1;
  const pageSize = 15;

  const field = name => form.elements.namedItem(name);
  const completeField = name => completeForm.elements.namedItem(name);

  function readNamedFilters(text) {
    if (!text.trim()) return filterNames.map(() => '');
    const values = filterNames.map(() => '');
    const pattern = /\s*(id|any|vehicle|registration|service)\s*:\s*("(?:\\.|[^"\\])*")\s*(,|$)/giy;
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

  function matchesSearch(value, query) {
    const text = String(value).toLowerCase();
    return matchFromStart ? text.startsWith(query) : text.includes(query);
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

  function moneyText(cents) {
    const value = BigInt(cents);
    return `$${value / 100n}.${String(value % 100n).padStart(2, '0')}`;
  }

  function parseCost(text) {
    text = text.trim();

    if (!/^\d+(\.\d{1,2})?$/.test(text)) {
      throw new Error(
        'Enter a cost of zero or more with at most two decimal places.'
      );
    }

    const [dollars, fraction = ''] = text.split('.');
    const cents = BigInt(dollars) * 100n
      + BigInt(fraction.padEnd(2, '0'));

    if (cents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Cost is outside the supported range.');
    }

    return Number(cents);
  }

  function timestamp(value) {
    const text = value.replace('T', ' ');
    return text.length === 16 ? `${text}:00` : text;
  }

  function nowInput() {
    return new Date().toISOString().slice(0, 19);
  }

  function vehicleText(item) {
    return `${item.model_year} ${item.make} ${item.model}`
      + ` (${item.registration_no})`;
  }

  function updatePagination() {
    find('maintenance-prev-page').disabled = busy || page <= 1;
    find('maintenance-next-page').disabled = busy || page >= pages;
    find('maintenance-page-info').textContent = `Page ${page} of ${pages}`;
  }

  function setBusy(value) {
    busy = value;
    section.querySelectorAll('button').forEach(button => {
      button.disabled = value;
    });
    updatePagination();
  }

  async function run(action, errorTarget = message) {
    if (busy) return;

    setBusy(true);
    errorTarget.textContent = '';

    try {
      await action();
    } catch (error) {
      errorTarget.textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = String(value);
    row.append(cell);
    return cell;
  }

  function addButton(cell, text, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = text;
    button.setAttribute('aria-label', label);
    button.disabled = busy;
    button.addEventListener('click', action);
    cell.append(button);
  }

  function affectedCell(row, record) {
    const cell = addCell(row, '');
    const affected = record.affected_reservations;

    if (!affected.length) {
      cell.textContent = '—';
      return;
    }

    const list = document.createElement('ul');
    list.className = 'maintenance-affected';

    for (const rental of affected) {
      const item = document.createElement('li');
      item.textContent = `#${rental.rental_id} ${rental.customer_name},`
        + ` ${rental.pickup_at} to ${rental.due_at}`;
      list.append(item);
    }

    cell.append(list);
  }

  function render() {
    const query = search.value.trim().toLowerCase();
    const activeFilters = filtersExpanded
      ? [search.value, ...filterInputs.map(input => input.value)]
      : readNamedFilters(search.value);

    const matches = records.filter(record => {
      const finished = record.completed_at !== null;
      if (statusFilter.value === 'unfinished' && finished) return false;
      if (statusFilter.value === 'completed' && !finished) return false;

      const vehicleParts = [String(record.model_year), record.make, record.model];
      const vehicle = vehicleParts.join(' ');
      const allFields = [String(record.maintenance_id), vehicle,
        record.registration_no, record.service_type, ...vehicleParts];
      const candidates = [
        [String(record.maintenance_id)],
        allFields,
        [vehicle, ...vehicleParts],
        [record.registration_no],
        [record.service_type],
      ];

      if (activeFilters === null) {
        return allFields.some(value => matchesSearch(value, query));
      }

      return activeFilters.every((value, index) => {
        const criterion = value.trim().toLowerCase();
        if (!criterion) return true;
        return candidates[index].some(candidate => matchesSearch(candidate, criterion));
      });
    });

    pages = Math.max(1, Math.ceil(matches.length / pageSize));
    page = Math.min(page, pages);

    const body = find('maintenance-rows');
    body.replaceChildren();

    const start = (page - 1) * pageSize;

    for (const record of matches.slice(start, start + pageSize)) {
      const finished = record.completed_at !== null;
      const row = document.createElement('tr');
      addCell(row, record.maintenance_id);
      addCell(row, vehicleText(record));
      addCell(row, record.service_type);
      addCell(row, record.started_at);
      addCell(row, record.completed_at ?? '—');
      addCell(row, moneyText(record.cost_cents));
      addCell(row, finished ? 'Completed' : 'Unfinished');
      affectedCell(row, record);

      const actions = addCell(row, '');
      actions.className = 'row-actions';

      if (finished) {
        actions.textContent = '—';
      } else {
        addButton(
          actions, 'Complete',
          `Complete maintenance record ${record.maintenance_id}`,
          () => openComplete(record)
        );
      }

      body.append(row);
    }

    if (!matches.length) {
      const row = document.createElement('tr');
      const cell = addCell(row, records.length
        ? 'No matching maintenance records.'
        : 'No maintenance records yet. Start maintenance to add one.');
      cell.colSpan = 9;
      body.append(row);
    }

    find('maintenance-list-status').textContent = matches.length
      ? `Showing ${start + 1}–${Math.min(start + pageSize, matches.length)}`
        + ` of ${matches.length} maintenance record${matches.length === 1 ? '' : 's'}`
      : 'No matching maintenance records.';

    find('maintenance-pagination').hidden = matches.length === 0;
    updatePagination();
  }

  async function loadData() {
    const [maintenanceData, vehicleData, rentalData] = await Promise.all([
      api('/maintenance'),
      api('/vehicles'),
      api('/rentals'),
    ]);

    records = maintenanceData.maintenance;
    vehicles = vehicleData.vehicles;

    // Explain in the vehicle list why some vehicles cannot start a job.
    blockedVehicles = new Map();
    for (const rental of rentalData.rentals) {
      if (rental.status === 'active') {
        blockedVehicles.set(rental.vehicle_id, 'actively rented');
      }
    }
    for (const record of records) {
      if (record.completed_at === null) {
        blockedVehicles.set(record.vehicle_id, 'in maintenance');
      }
    }

    render();
  }

  function updateVehicleNote() {
    const id = Number(field('vehicle_id').value);
    const reason = blockedVehicles.get(id);
    find('maintenance-vehicle-note').textContent = reason
      ? `This vehicle is ${reason} and cannot start maintenance now.`
      : '';
  }

  function openEditor() {
    run(async () => {
      // Reload records and vehicles before opening the form.
      await loadData();

      if (!vehicles.length) {
        throw new Error('Add a vehicle on the Inventory page first.');
      }

      form.reset();
      formError.textContent = '';
      field('vehicle_id').replaceChildren();

      for (const vehicle of vehicles) {
        const reason = blockedVehicles.get(vehicle.vehicle_id);
        const option = new Option(
          `${vehicle.make} ${vehicle.model} (${vehicle.registration_no})`
            + (reason ? ` — ${reason}` : ''),
          String(vehicle.vehicle_id)
        );
        option.disabled = Boolean(reason);
        field('vehicle_id').add(option);
      }

      const firstFree = vehicles.find(
        vehicle => !blockedVehicles.has(vehicle.vehicle_id)
      );
      if (firstFree) field('vehicle_id').value = firstFree.vehicle_id;

      field('started_at').value = nowInput();
      field('cost').value = '0.00';
      updateVehicleNote();
      editor.showModal();
      field('service_type').focus();
    });
  }

  function openComplete(record) {
    if (busy) return;

    completingId = record.maintenance_id;
    completeForm.reset();
    completeError.textContent = '';
    find('complete-editor-info').textContent =
      `Record #${record.maintenance_id}: ${record.service_type} on `
      + `${vehicleText(record)}, started ${record.started_at} UTC.`;
    completeField('completed_at').value = nowInput();
    completeField('cost').value = moneyText(record.cost_cents).slice(1);
    completeEditor.showModal();
    completeField('completed_at').focus();
  }

  async function refreshAfterSave(text) {
    message.textContent = text;

    try {
      await loadData();
    } catch (error) {
      message.textContent =
        `${text} Refresh failed: ${error.message} Click Refresh to retry.`;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      const vehicleId = Number(field('vehicle_id').value);

      if (!Number.isSafeInteger(vehicleId) || vehicleId <= 0) {
        throw new Error('Select an existing vehicle.');
      }

      const description = field('service_type').value.trim();
      if (!description) {
        throw new Error('Service description is required.');
      }

      if (!field('started_at').value) {
        throw new Error('Enter a start time.');
      }

      const data = {
        vehicle_id: vehicleId,
        service_type: description,
        started_at: timestamp(field('started_at').value),
        cost_cents: parseCost(field('cost').value),
      };

      const result = await api('/maintenance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      editor.close();
      await refreshAfterSave(
        `${result.message} Record ID: ${result.maintenance.maintenance_id}.`
      );
    }, formError);
  });

  completeForm.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      if (!completeField('completed_at').value) {
        throw new Error('Enter a completion time.');
      }

      const data = {
        completed_at: timestamp(completeField('completed_at').value),
        cost_cents: parseCost(completeField('cost').value),
      };

      const result = await api(`/maintenance/${completingId}/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });

      completeEditor.close();
      await refreshAfterSave(
        `${result.message} Record ID: ${result.maintenance.maintenance_id}.`
      );
    }, completeError);
  });

  find('add-maintenance').addEventListener('click', openEditor);
  find('refresh-maintenance').addEventListener('click', () => {
    run(loadData);
  });

  field('vehicle_id').addEventListener('change', updateVehicleNote);

  for (const [buttonId, dialog] of [
    ['cancel-maintenance-editor', editor],
    ['cancel-complete-editor', completeEditor],
  ]) {
    find(buttonId).addEventListener('click', () => {
      if (!busy) dialog.close();
    });
    dialog.addEventListener('cancel', event => {
      if (busy) event.preventDefault();
    });
  }

  function resetSearchPage() {
    page = 1;
    render();
  }

  search.addEventListener('input', resetSearchPage);
  filterInputs.forEach(input => input.addEventListener('input', resetSearchPage));
  filterToggle.addEventListener('click', () => {
    if (filtersExpanded) {
      const values = [search.value, ...filterInputs.map(input => input.value)]
        .map(value => value.trim());
      const onlyAny = values.every((value, index) => index === ANY || !value);
      // An all-field criterion on its own collapses back to a plain search.
      search.value = onlyAny ? values[ANY] : values
        .map((value, index) => value
          ? `${filterNames[index]}: ${JSON.stringify(value)}` : '')
        .filter(Boolean).join(', ');
    } else {
      const parsed = readNamedFilters(search.value);
      const values = parsed ?? filterNames.map(() => '');
      // A plain search keeps its all-field meaning as the Any field criterion.
      if (parsed === null) values[ANY] = search.value;
      [search, ...filterInputs].forEach((input, index) => { input.value = values[index]; });
    }
    filtersExpanded = !filtersExpanded;
    extraFilters.classList.toggle('expanded', filtersExpanded);
    extraFilters.inert = !filtersExpanded;
    extraFilters.setAttribute('aria-hidden', String(!filtersExpanded));
    filterToggle.setAttribute('aria-expanded', String(filtersExpanded));
    filterToggle.textContent = filtersExpanded ? 'Collapse filters' : 'Expand filters';
    find('maintenance-search-label').textContent = filtersExpanded ? 'Record ID' : 'Search maintenance';
    search.placeholder = filtersExpanded ? 'Record ID' : 'Record ID, vehicle, registration, or service';
    resetSearchPage();
  });
  matchStartToggle.addEventListener('click', () => {
    matchFromStart = !matchFromStart;
    matchStartToggle.setAttribute('aria-pressed', String(matchFromStart));
    resetSearchPage();
  });
  find('clear-maintenance-filters').addEventListener('click', () => {
    [search, ...filterInputs].forEach(input => { input.value = ''; });
    resetSearchPage();
    search.focus();
  });

  statusFilter.addEventListener('change', resetSearchPage);

  find('maintenance-prev-page').addEventListener('click', () => {
    if (!busy && page > 1) {
      page -= 1;
      render();
    }
  });

  find('maintenance-next-page').addEventListener('click', () => {
    if (!busy && page < pages) {
      page += 1;
      render();
    }
  });

  run(loadData);
})();
