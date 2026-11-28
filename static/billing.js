(() => {
  const find = id => document.getElementById(id);
  const section = find('billing-section');
  const rentalRows = find('billing-rental-rows');
  const rentalSearch = find('billing-search');
  const extraFilters = find('billing-extra-filters');
  const filterToggle = find('toggle-billing-filters');
  const matchStartToggle = find('billing-match-start');
  const filterNames = ['id', 'customer', 'vehicle', 'registration'];
  const filterInputs = ['customer', 'vehicle', 'registration']
    .map(name => find(`billing-filter-${name}`));
  let filtersExpanded = false;
  let matchFromStart = false;

  function readNamedFilters(text) {
    if (!text.trim()) return ['', '', '', ''];
    const values = ['', '', '', ''];
    const pattern = /\s*(id|customer|vehicle|registration)\s*:\s*("(?:\\.|[^"\\])*")\s*(,|$)/giy;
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

  let rentalRecords = [];
  let page = 1;
  let pages = 1;
  const pageSize = 15;
  const search = rentalSearch;
  const statusFilter = find('billing-status');

  function updatePagination() {
    find('billing-prev-page').disabled = busy || page <= 1;
    find('billing-next-page').disabled = busy || page >= pages;
    find('billing-page-info').textContent = `Page ${page} of ${pages}`;
  }

  const details = find('billing-details');
  const statementDialog = find('billing-statement');
  const returnEditor = find('return-editor');
  const message = find('billing-message');
  const paymentForm = find('payment-form');
  const paymentEditor = find('payment-editor');
  const paymentError = find('payment-form-error');
  const returnForm = find('return-form');
  const previewResult = find('return-preview-result');

  let statement = null;
  let currentId = null;
  let editingPaymentId = null;
  let busy = false;

  const paymentField = name => paymentForm.elements.namedItem(name);
  const returnField = () => returnForm.elements.namedItem('returned_at');

  function decimal(cents) {
    let value = BigInt(cents);
    const sign = value < 0n ? '-' : '';
    if (value < 0n) value = -value;

    return sign + `${value / 100n}.`
      + String(value % 100n).padStart(2, '0');
  }

  function money(cents) {
    return cents < 0
      ? `-$${decimal(-cents)}`
      : `$${decimal(cents)}`;
  }

  function parseAmount(text) {
    text = text.trim();

    if (!/^\d+(\.\d{1,2})?$/.test(text)) {
      throw new Error(
        'Enter a positive amount with at most two decimal places.'
      );
    }

    const [dollars, fraction = ''] = text.split('.');
    const cents = BigInt(dollars) * 100n
      + BigInt(fraction.padEnd(2, '0'));

    if (cents <= 0n || cents > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new Error('Payment amount is outside the supported range.');
    }

    return Number(cents);
  }

  function timestamp(value) {
    const text = value.replace('T', ' ');
    return text.length === 16 ? `${text}:00` : text;
  }

  function utcInputNow() {
    return new Date().toISOString().slice(0, 19);
  }

  async function api(path, options = {}) {
    let response;

    try {
      response = await fetch(`/api/rentals${path}`, options);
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

  function updateControls() {
    section.querySelectorAll('[data-rental-action]').forEach(button => {
      button.disabled = busy || (button.dataset.rentalAction !== 'statement' && button.dataset.rentalStatus !== 'active');
    });
    updatePagination();
    const active = statement?.rental.status === 'active';
    const returned = Boolean(statement?.rental.returned_at);

    find('add-payment').disabled =
      busy || !active || statement.balance_cents <= 0;

    find('complete-return').disabled =
      busy || !active || !returned || statement.balance_cents !== 0;
  }

  function setBusy(value) {
    busy = value;
    rentalSearch.disabled = value;

    section.querySelectorAll('button').forEach(button => {
      button.disabled = value;
    });

    updateControls();
  }

  async function run(action, errorTarget = message) {
    if (busy) return;

    setBusy(true);
    errorTarget.textContent = '';

    try {
      await action();
    } catch (error) {
      const target = errorTarget === message && returnEditor.open
        ? find('return-action-message')
        : errorTarget === message && statementDialog.open
          ? find('billing-statement-message') : errorTarget;
      target.textContent = error.message;
    } finally {
      setBusy(false);
    }
  }

  function warningText(ids) {
    return ids.length
      ? 'Late return affects reservation IDs: '
        + ids.join(', ')
        + '. Reassign or cancel these reservations in Reservations.'
      : '';
  }

  function addCell(row, text) {
    const cell = document.createElement('td');
    cell.textContent = String(text);
    row.append(cell);
    return cell;
  }

  function addButton(cell, label, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.disabled = busy;
    button.addEventListener('click', action);
    cell.append(button);
  }

  function renderStatement() {
    if (!statement) {
      details.hidden = true;
      updateControls();
      return;
    }

    const rental = statement.rental;
    const active = rental.status === 'active';
    const returned = Boolean(rental.returned_at);
    const quote = statement.charge_type === 'quote';

    details.hidden = false;
    find('billing-rental-heading').textContent =
      `Rental #${rental.rental_id} — ${rental.status}`;

    find('billing-rental-info').textContent =
      `${rental.customer_name} · ${rental.make} ${rental.model}`
      + ` (${rental.registration_no}) · Pickup: ${rental.pickup_at} UTC`
      + ` · Due: ${rental.due_at} UTC`;

    find('billing-charge-label').textContent =
      quote ? 'Contracted-term quote' : 'Final charge';

    find('billing-charge-note').textContent = quote
      ? 'Quote for the agreed term. Additional late time is finalized '
        + 'when the actual return is recorded.'
      : statement.charge_type === 'cancelled'
        ? 'Cancelled reservation: no rental charge.'
        : 'Final charge uses the agreed term or actual return, '
          + 'whichever ends later.';

    find('billing-rate').textContent =
      money(rental.agreed_daily_rate_cents);
    find('billing-days').textContent = statement.billed_days;
    find('billing-charge').textContent = money(statement.charge_cents);
    find('billing-paid').textContent = money(statement.paid_cents);
    find('billing-balance').textContent = money(statement.balance_cents);
    find('billing-warnings').textContent =
      warningText(statement.affected_reservation_ids);

    const body = find('payment-rows');
    body.replaceChildren();

    for (const payment of statement.payments) {
      const row = document.createElement('tr');
      addCell(row, payment.payment_id);
      addCell(row, money(payment.amount_cents));
      addCell(row, payment.paid_at);
      addCell(row, payment.method);

      const actions = addCell(row, '');
      actions.className = 'row-actions';

      if (active) {
        addButton(actions, 'Edit', () => openPayment(payment));
        addButton(actions, 'Delete', () => deletePayment(payment));
      } else {
        actions.textContent = '—';
      }

      body.append(row);
    }

    if (!statement.payments.length) {
      const row = document.createElement('tr');
      const cell = addCell(row, 'No payments recorded.');
      cell.colSpan = 5;
      body.append(row);
    }

    returnForm.hidden = !active || returned;
    find('complete-return').hidden = !active || !returned;
    previewResult.textContent = '';

    if (rental.status === 'completed') {
      find('billing-return-status').textContent =
        `Completed. Actual return: ${rental.returned_at} UTC. `
        + 'Rental and payment history are preserved.';
    } else if (active && returned) {
      find('billing-return-status').textContent =
        `Actual return: ${rental.returned_at} UTC. `
        + (statement.balance_cents === 0
          ? 'Fully paid. Complete the rental to release the vehicle.'
          : 'Record the remaining payment before completion. '
            + 'Payment timestamps must be at or before the return time.');
    } else if (active) {
      find('billing-return-status').textContent =
        'No return recorded. Preview the final bill, then record '
        + 'the actual return. Completion requires full payment.';
    } else {
      find('billing-return-status').textContent =
        'Payments and returns are available only for active rentals.';
    }

    updateControls();
  }

  async function loadStatement(rentalId) {
    statement = null;
    currentId = null;
    renderStatement();

    const data = await api(`/${rentalId}/statement`);
    statement = data.statement;
    currentId = statement.rental.rental_id;
    renderStatement();
  }

  function renderRentalChoices() {
    const query = rentalSearch.value.trim().toLowerCase();
    const activeFilters = filtersExpanded
      ? [search.value, ...filterInputs.map(input => input.value)]
      : readNamedFilters(search.value);
    const matches = rentalRecords.filter(rental => {
      if (statusFilter.value && rental.status !== statusFilter.value) return false;
      const vehicleParts = [String(rental.model_year), rental.make, rental.model];
      const values = [String(rental.rental_id), rental.customer_name,
        vehicleParts.join(' '), rental.registration_no];
      if (activeFilters === null) {
        return [...values, ...vehicleParts].some(value => matchesSearch(value, query));
      }
      return activeFilters.every((value, index) => {
        const criterion = value.trim().toLowerCase();
        if (!criterion) return true;
        const candidates = index === 2 ? [values[index], ...vehicleParts] : [values[index]];
        return candidates.some(candidate => matchesSearch(candidate, criterion));
      });
    });
    rentalRows.replaceChildren();
    pages = Math.max(1, Math.ceil(matches.length / pageSize));
    page = Math.min(page, pages);
    const start = (page - 1) * pageSize;
    for (const rental of matches.slice(start, start + pageSize)) {
      const row = document.createElement('tr');
      const status = rental.status.charAt(0).toUpperCase() + rental.status.slice(1);
      for (const value of [rental.rental_id, rental.customer_name,
        `${rental.model_year} ${rental.make} ${rental.model}`, rental.registration_no, status]) {
        const cell = document.createElement('td');
        cell.textContent = String(value);
        row.append(cell);
      }
      const actions = document.createElement('td');
      actions.className = 'billing-row-actions';
      for (const [label, action] of [['Record payment', 'payment'], ['Record return', 'return'], ['View statement', 'statement']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.dataset.rentalAction = action;
        button.dataset.rentalStatus = rental.status;
        button.disabled = busy || (action !== 'statement' && rental.status !== 'active');
        button.setAttribute('aria-label', `${label} for rental ${rental.rental_id}`);
        button.addEventListener('click', async () => {
          if (busy) return;
          let loaded = false;
          await run(async () => {
            await loadStatement(rental.rental_id);
            loaded = true;
          });
          if (!loaded) return;
          if (action === 'payment') {
            if (statement.balance_cents <= 0) {
              message.textContent = 'This rental has no outstanding balance.';
              return;
            }
            openPayment();
          } else if (action === 'return') {
            find('return-rental-info').textContent = `Rental #${currentId} · ${rental.customer_name} · ${rental.registration_no}`;
            find('return-action-message').textContent = '';
            returnEditor.showModal();
          } else {
            find('billing-statement-message').textContent = '';
            statementDialog.showModal();
            find('billing-rental-heading').focus();
          }
        });
        actions.append(button);
      }
      row.append(actions);
      rentalRows.append(row);
    }
    if (!matches.length) {
      const row = document.createElement('tr');
      const cell = document.createElement('td');
      cell.colSpan = 6;
      cell.textContent = 'No matching rentals.';
      row.append(cell);
      rentalRows.append(row);
    }
    find('billing-search-status').textContent = matches.length
      ? `Showing ${start + 1}–${Math.min(start + pageSize, matches.length)} of ${matches.length} rentals`
      : 'No matching rentals.';
    find('billing-pagination').hidden = matches.length === 0;
    updatePagination();
    updateControls();
  }

  function resetSearchPage() {
    page = 1;
    renderRentalChoices();
  }

  search.addEventListener('input', resetSearchPage);
  filterInputs.forEach(input => input.addEventListener('input', resetSearchPage));
  filterToggle.addEventListener('click', () => {
    if (filtersExpanded) {
      search.value = [search.value, ...filterInputs.map(input => input.value)]
        .map((value, index) => value.trim()
          ? `${filterNames[index]}: ${JSON.stringify(value.trim())}` : '')
        .filter(Boolean).join(', ');
    } else {
      const parsed = readNamedFilters(search.value);
      // Preserve a plain, all-field search as a named customer criterion when expanding.
      const values = parsed ?? ['', search.value, '', ''];
      [search, ...filterInputs].forEach((input, index) => { input.value = values[index]; });
    }
    filtersExpanded = !filtersExpanded;
    extraFilters.classList.toggle('expanded', filtersExpanded);
    extraFilters.inert = !filtersExpanded;
    extraFilters.setAttribute('aria-hidden', String(!filtersExpanded));
    filterToggle.setAttribute('aria-expanded', String(filtersExpanded));
    filterToggle.textContent = filtersExpanded ? 'Collapse filters' : 'Expand filters';
    find('billing-search-label').textContent = filtersExpanded ? 'Rental ID' : 'Search rentals';
    search.placeholder = filtersExpanded ? 'Rental ID' : 'Rental ID, customer, vehicle, or registration';
    resetSearchPage();
  });
  matchStartToggle.addEventListener('click', () => {
    matchFromStart = !matchFromStart;
    matchStartToggle.setAttribute('aria-pressed', String(matchFromStart));
    resetSearchPage();
  });
  find('clear-billing-filters').addEventListener('click', () => {
    [search, ...filterInputs].forEach(input => { input.value = ''; });
    resetSearchPage();
    search.focus();
  });

  statusFilter.addEventListener('change', () => {
    page = 1;
    renderRentalChoices();
  });

  find('billing-prev-page').addEventListener('click', () => {
    if (!busy && page > 1) {
      page -= 1;
      renderRentalChoices();
    }
  });

  find('billing-next-page').addEventListener('click', () => {
    if (!busy && page < pages) {
      page += 1;
      renderRentalChoices();
    }
  });



  async function loadPage() {
    const wanted = currentId;
    const data = await api('');
    const rentals = [...data.rentals];

    const order = { active: 0, completed: 1, reserved: 2, cancelled: 3 };
    rentals.sort((a, b) =>
      order[a.status] - order[b.status] || b.rental_id - a.rental_id
    );

    rentalRecords = rentals;
    renderRentalChoices();

    if (!rentals.length) {
      statement = null;
      currentId = null;
      renderStatement();
      message.textContent = 'No rentals available.';
      return;
    }

    if (wanted && rentals.some(rental => rental.rental_id === wanted)) {
      await loadStatement(wanted);
    } else {
      statement = null;
      currentId = null;
      renderStatement();
    }
  }

  async function refreshAfterSave(text) {
    message.textContent = text;
    if (returnEditor.open) find('return-action-message').textContent = text;

    try {
      await loadPage();
    } catch (error) {
      statement = null;
      currentId = null;
      renderStatement();
      message.textContent =
        `${text} Refresh failed: ${error.message} Click Refresh to retry.`;
    }
  }

  function openPayment(payment = null) {
    if (busy || !statement || statement.rental.status !== 'active') return;

    editingPaymentId = payment?.payment_id ?? null;
    paymentForm.reset();
    paymentError.textContent = '';

    find('payment-editor-heading').textContent =
      payment ? 'Edit payment' : 'Record payment';

    paymentField('amount').value = payment
      ? decimal(payment.amount_cents)
      : statement.balance_cents > 0
        ? decimal(statement.balance_cents)
        : '';
    paymentField('paid_at').min =
      statement.rental.pickup_at.replace(' ', 'T');

    paymentField('paid_at').max = statement.rental.returned_at
      ? statement.rental.returned_at.replace(' ', 'T')
      : '';
    paymentField('paid_at').value = payment
      ? payment.paid_at.replace(' ', 'T')
      : statement.rental.returned_at
        ? statement.rental.returned_at.replace(' ', 'T')
        : utcInputNow();

    paymentField('method').value = payment?.method || 'cash';
    paymentEditor.showModal();
  }

  paymentForm.addEventListener('submit', event => {
    event.preventDefault();

    run(async () => {
      const path = editingPaymentId === null
        ? `/${currentId}/payments`
        : `/${currentId}/payments/${editingPaymentId}`;

      const result = await api(path, jsonOptions(
        editingPaymentId === null ? 'POST' : 'PUT',
        {
          amount_cents: parseAmount(paymentField('amount').value),
          paid_at: timestamp(paymentField('paid_at').value),
          method: paymentField('method').value,
        }
      ));

      paymentEditor.close();
      await refreshAfterSave(result.message);
    }, paymentError);
  });

  function deletePayment(payment) {
    if (busy || !window.confirm(`Delete payment #${payment.payment_id}?`)) {
      return;
    }

    run(async () => {
      const result = await api(
        `/${currentId}/payments/${payment.payment_id}`,
        { method: 'DELETE' }
      );
      await refreshAfterSave(result.message);
    });
  }

  find('preview-return').addEventListener('click', () => {
    if (!returnForm.reportValidity()) return;

    run(async () => {
      const entered = returnField().value;
      const result = await api(
        `/${currentId}/return-preview`,
        jsonOptions('POST', { returned_at: timestamp(entered) })
      );

      // Do not show a result for a time edited while the request ran.
      if (returnField().value !== entered) return;

      const preview = result.statement;
      previewResult.textContent =
        `Preview only; nothing saved. ${preview.billed_days} billed days. `
        + `Final charge: ${money(preview.charge_cents)}. `
        + `Paid: ${money(preview.paid_cents)}. `
        + `Remaining: ${money(preview.balance_cents)}. `
        + warningText(preview.affected_reservation_ids);
    }, previewResult);
  });

  returnField().addEventListener('input', () => {
    previewResult.textContent = '';
  });

  returnForm.addEventListener('submit', event => {
    event.preventDefault();
    if (busy) return;

    const returnedAt = timestamp(returnField().value);

    if (!window.confirm(
      `Record actual return at ${returnedAt} UTC for rental #${currentId}?`
    )) return;

    run(async () => {
      const result = await api(
        `/${currentId}/return`,
        jsonOptions('POST', { returned_at: returnedAt })
      );
      await refreshAfterSave(result.message);
    });
  });

  find('complete-return').addEventListener('click', () => {
    if (busy || !window.confirm(`Complete rental #${currentId}?`)) return;

    run(async () => {
      const result = await api(`/${currentId}/complete`, { method: 'POST' });
      await refreshAfterSave(result.message);
    });
  });

  find('close-return-editor').addEventListener('click', () => {
    if (!busy) returnEditor.close();
  });
  returnEditor.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });

  find('close-billing-statement').addEventListener('click', () => {
    if (!busy) statementDialog.close();
  });
  statementDialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });

  find('refresh-billing').addEventListener('click', () => run(loadPage));
  find('add-payment').addEventListener('click', () => openPayment());

  find('cancel-payment-editor').addEventListener('click', () => {
    if (!busy) paymentEditor.close();
  });

  paymentEditor.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });

  run(loadPage);
})();
