(() => {
  const find = id => document.getElementById(id);
  const section = find('dashboard-section');
  const message = find('dashboard-message');
  const refreshButton = find('refresh-dashboard');
  const tables = {
    active: { body: find('active-rows'), columns: 6 },
    overdue: { body: find('overdue-rows'), columns: 6 },
  };
  // Rows shown before a table scrolls inside its frame.
  const VISIBLE_ROWS = 4;
  const SVG = 'http://www.w3.org/2000/svg';
  // Validated categorical slots (see --series-* in styles.css); a
  // category keeps its slot by category order, never by rank.
  const SERIES_SLOTS = 5;
  let loading = false;

  async function api(path) {
    let response;

    try {
      response = await fetch(`/api${path}`);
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

  function vehicleText(item) {
    return `${item.model_year} ${item.make} ${item.model}`
      + ` (${item.registration_no})`;
  }

  function utc(text) {
    return Date.parse(`${text.replace(' ', 'T')}Z`);
  }

  function durationText(milliseconds) {
    const minutes = Math.max(0, Math.floor(milliseconds / 60000));
    const days = Math.floor(minutes / 1440);
    const hours = Math.floor((minutes % 1440) / 60);
    if (days) return `${days} d ${hours} h`;
    if (hours) return `${hours} h ${minutes % 60} min`;
    return `${minutes} min`;
  }

  function addCell(row, value) {
    const cell = document.createElement('td');
    cell.textContent = String(value);
    row.append(cell);
    return cell;
  }

  function addTag(parent, text, kind) {
    const tag = document.createElement('span');
    tag.className = 'dashboard-tag';
    tag.dataset.kind = kind;
    tag.textContent = text;
    parent.append(tag);
  }

  function fillTable(table, records, emptyText, renderRow) {
    table.body.replaceChildren();

    for (const record of records) {
      const row = document.createElement('tr');
      renderRow(row, record);
      table.body.append(row);
    }

    if (!records.length) {
      const row = document.createElement('tr');
      const cell = addCell(row, emptyText);
      cell.colSpan = table.columns;
      table.body.append(row);
    }

    limitRows(table);
  }

  // Cap the frame at the header plus the first four rows. Rows can wrap
  // to different heights, so measure them rather than assume a size.
  function limitRows(table) {
    const frame = table.body.closest('.dashboard-table');
    frame.style.maxHeight = '';
    frame.scrollTop = 0;

    const header = frame.querySelector('thead').getBoundingClientRect().height;
    frame.style.setProperty('--dashboard-header-height', `${Math.ceil(header)}px`);

    const rows = [...table.body.rows];
    if (rows.length <= VISIBLE_ROWS) return;
    const visible = rows.slice(0, VISIBLE_ROWS)
      .reduce((total, row) => total + row.getBoundingClientRect().height, 0);
    const borders = frame.offsetHeight - frame.clientHeight;
    frame.style.maxHeight = `${Math.ceil(header + visible + borders)}px`;
  }

  let resizeFrame = 0;
  window.addEventListener('resize', () => {
    cancelAnimationFrame(resizeFrame);
    resizeFrame = requestAnimationFrame(() => {
      Object.values(tables).forEach(limitRows);
    });
  });

  function svg(name, attributes = {}) {
    const node = document.createElementNS(SVG, name);
    for (const [key, value] of Object.entries(attributes)) {
      node.setAttribute(key, value);
    }
    return node;
  }

  // Draws a ring of segments ({ value, color, label, key }) out of `total`.
  function drawRing(container, segments, total, centerValue, centerLabel) {
    const radius = 48;
    const circumference = 2 * Math.PI * radius;
    const gap = 2;
    const ring = svg('svg', {
      viewBox: '0 0 120 120',
      role: 'img',
      'aria-label': `${centerValue} ${centerLabel}`,
    });

    ring.append(svg('circle', {
      cx: 60, cy: 60, r: radius, class: 'dashboard-ring-track',
    }));

    const shown = segments.filter(segment => segment.value > 0);
    let offset = 0;

    for (const segment of shown) {
      const length = total ? (segment.value / total) * circumference : 0;
      // Leave a small surface gap between neighbouring segments.
      const drawn = shown.length > 1 || segment.value < total
        ? Math.max(length - gap, 0.5) : length;
      const arc = svg('circle', {
        cx: 60, cy: 60, r: radius,
        class: 'dashboard-ring-segment',
        stroke: segment.color,
        'stroke-dasharray': `${drawn} ${circumference}`,
        'stroke-dashoffset': String(-offset),
        'data-key': segment.key,
      });
      const title = svg('title');
      title.textContent = segment.label;
      arc.append(title);
      ring.append(arc);
      offset += length;
    }

    const value = svg('text', {
      x: 60, y: 58, class: 'dashboard-ring-value', 'aria-hidden': 'true',
    });
    value.textContent = centerValue;
    const label = svg('text', {
      x: 60, y: 76, class: 'dashboard-ring-label', 'aria-hidden': 'true',
    });
    label.textContent = centerLabel;
    ring.append(value, label);

    container.replaceChildren(ring);
    return ring;
  }

  // Hovering a segment or its legend row highlights that category.
  function linkHover(ring, legend) {
    const setFocus = key => {
      ring.classList.toggle('has-focus', key !== null);
      for (const node of [...ring.querySelectorAll('[data-key]'),
        ...legend.querySelectorAll('[data-key]')]) {
        node.classList.toggle('is-focus', node.dataset.key === key);
      }
    };
    for (const node of [...ring.querySelectorAll('[data-key]'),
      ...legend.querySelectorAll('[data-key]')]) {
      node.addEventListener('pointerenter', () => setFocus(node.dataset.key));
      node.addEventListener('pointerleave', () => setFocus(null));
    }
  }

  function legendMessage(legend, text) {
    const item = document.createElement('li');
    item.className = 'dashboard-legend-empty';
    item.textContent = text;
    legend.replaceChildren(item);
  }

  function renderAvailable(data) {
    const summary = data.summary;
    const legend = find('available-legend');

    const segments = data.available_by_category.map((category, index) => {
      const slot = index < SERIES_SLOTS ? `${index + 1}` : 'other';
      return {
        ...category,
        key: String(category.category_id),
        value: category.available_vehicles,
        color: `var(--series-${slot})`,
        label: `${category.category_name}: ${category.available_vehicles}`
          + ` of ${category.total_vehicles} available`,
      };
    });

    const ring = drawRing(
      find('available-ring'), segments, summary.total_vehicles,
      String(summary.available_vehicles),
      `of ${summary.total_vehicles} available`
    );

    if (!segments.length || !summary.total_vehicles) {
      legendMessage(legend, 'No vehicles yet. Add vehicles on the Inventory page.');
      return;
    }

    legend.replaceChildren();

    for (const segment of segments) {
      const item = document.createElement('li');
      item.dataset.key = segment.key;
      const details = document.createElement('details');
      const summaryRow = document.createElement('summary');

      const swatch = document.createElement('span');
      swatch.className = 'dashboard-swatch';
      swatch.style.background = segment.color;
      const name = document.createElement('span');
      name.className = 'dashboard-legend-name';
      name.textContent = segment.category_name;
      const count = document.createElement('span');
      count.className = 'dashboard-legend-count';
      count.textContent =
        `${segment.available_vehicles} of ${segment.total_vehicles}`;
      summaryRow.append(swatch, name, count);
      details.append(summaryRow);

      const vehicles = data.available_vehicles.filter(
        vehicle => vehicle.category_name === segment.category_name
      );
      const list = document.createElement('ul');
      list.className = 'dashboard-vehicle-list';
      for (const vehicle of vehicles) {
        const entry = document.createElement('li');
        entry.textContent = vehicleText(vehicle);
        if (vehicle.next_reservation_at) {
          const note = document.createElement('span');
          note.className = 'dashboard-note';
          note.textContent = `Next reservation ${vehicle.next_reservation_at}`;
          entry.append(note);
          if (vehicle.next_reservation_at <= data.as_of) {
            entry.append(' ');
            addTag(entry, 'Pickup due', 'neutral');
          }
        }
        list.append(entry);
      }
      if (!vehicles.length) {
        const entry = document.createElement('li');
        entry.textContent = 'None available right now.';
        list.append(entry);
      }
      details.append(list);
      item.append(details);
      legend.append(item);
    }

    linkHover(ring, legend);
  }

  function renderMaintenance(data) {
    const summary = data.summary;
    const list = find('maintenance-list');
    const count = summary.vehicles_in_maintenance;

    const ring = drawRing(
      find('maintenance-ring'),
      [{
        key: 'maintenance',
        value: count,
        color: 'var(--text-primary)',
        label: `${count} of ${summary.total_vehicles} vehicles in maintenance`,
      }],
      summary.total_vehicles,
      String(count),
      `of ${summary.total_vehicles} vehicles`
    );
    ring.classList.add('is-single');

    if (!data.maintenance_vehicles.length) {
      legendMessage(list, summary.total_vehicles
        ? 'No vehicles are in maintenance.'
        : 'No vehicles yet. Add vehicles on the Inventory page.');
      return;
    }

    list.replaceChildren();
    for (const record of data.maintenance_vehicles) {
      const item = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'dashboard-legend-name';
      name.textContent = vehicleText(record);
      const note = document.createElement('span');
      note.className = 'dashboard-note';
      const affected = record.affected_reservation_count;
      note.textContent = `#${record.maintenance_id} ${record.service_type}`
        + ` · since ${record.started_at}`
        + ` · ${moneyText(record.cost_cents)}`
        + (affected
          ? ` · ${affected} reservation${affected === 1 ? '' : 's'} affected`
          : '');
      item.append(name, note);
      list.append(item);
    }
  }

  function render(data) {
    const summary = data.summary;
    const overdue = data.active_rentals.filter(rental => rental.is_overdue);

    find('summary-active').textContent = summary.active_rentals;
    find('summary-overdue').textContent = summary.overdue_rentals;
    find('dashboard-as-of').textContent =
      `Information as of ${data.as_of} UTC.`;

    fillTable(tables.active, data.active_rentals,
      'No active rentals.', (row, rental) => {
        addCell(row, rental.rental_id);
        addCell(row, rental.customer_name);
        addCell(row, vehicleText(rental));
        addCell(row, rental.pickup_at);
        addCell(row, rental.due_at);
        const status = addCell(row, '');
        if (rental.is_overdue) addTag(status, 'Overdue', 'error');
        else addTag(status, 'On time', 'neutral');
        if (rental.returned_at) {
          const note = document.createElement('div');
          note.className = 'dashboard-note';
          note.textContent =
            `Returned ${rental.returned_at}, awaiting settlement`;
          status.append(note);
        }
      });

    fillTable(tables.overdue, overdue,
      'No overdue rentals.', (row, rental) => {
        addCell(row, rental.rental_id);
        addCell(row, rental.customer_name);
        addCell(row, rental.phone);
        addCell(row, vehicleText(rental));
        addCell(row, rental.due_at);
        addCell(row, durationText(utc(data.as_of) - utc(rental.due_at)));
      });

    renderAvailable(data);
    renderMaintenance(data);
  }

  function showUnavailable(text) {
    find('summary-active').textContent = '—';
    find('summary-overdue').textContent = '—';
    find('dashboard-as-of').textContent = '';
    for (const table of Object.values(tables)) {
      fillTable(table, [], text, () => {});
    }
    for (const [ringId, listId] of [
      ['available-ring', 'available-legend'],
      ['maintenance-ring', 'maintenance-list'],
    ]) {
      drawRing(find(ringId), [], 0, '—', 'unavailable');
      legendMessage(find(listId), text);
    }
  }

  async function load() {
    if (loading) return;
    loading = true;
    refreshButton.disabled = true;
    section.setAttribute('aria-busy', 'true');
    message.textContent = '';
    delete message.dataset.kind;

    try {
      const data = await api('/dashboard');
      render(data.dashboard);
    } catch (error) {
      message.textContent =
        `Dashboard information could not be loaded. ${error.message}`
        + ' Use Refresh to retry.';
      message.dataset.kind = 'error';
      showUnavailable('Information could not be loaded.');
    } finally {
      loading = false;
      refreshButton.disabled = false;
      section.removeAttribute('aria-busy');
    }
  }

  refreshButton.addEventListener('click', load);
  load();
})();
