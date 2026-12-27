// task-center.js — concurrent, task-scoped file-operation progress

const _operationTasks = new Map();
const _operationAutoDismissTimers = new Map();
let _operationTaskSequence = 0;
let _legacyProgressTaskId = null;
let _operationCenterCollapsed = localStorage.getItem('rhfiles-operation-center-collapsed') === '1';

function getSuccessNoticeDurationMs() {
  const raw = typeof G !== 'undefined' && G && G.settings ? Number(G.settings.noticeDurationMs) : NaN;
  if (!Number.isFinite(raw)) return 15000;
  return raw <= 0 ? 0 : raw;
}

function clearOperationAutoDismiss(taskId) {
  const timer = _operationAutoDismissTimers.get(taskId);
  if (timer != null) {
    clearTimeout(timer);
    _operationAutoDismissTimers.delete(taskId);
  }
}

function scheduleOperationAutoDismiss(taskId) {
  clearOperationAutoDismiss(taskId);
  const task = _operationTasks.get(taskId);
  if (!task || task.status !== 'complete') return;
  const duration = getSuccessNoticeDurationMs();
  if (duration <= 0) return;
  const timer = setTimeout(function() {
    _operationAutoDismissTimers.delete(taskId);
    dismissOperationTask(taskId);
  }, duration);
  _operationAutoDismissTimers.set(taskId, timer);
}

function rescheduleCompletedOperationTasks() {
  _operationTasks.forEach(function(task, taskId) {
    if (task.status === 'complete') scheduleOperationAutoDismiss(taskId);
    else clearOperationAutoDismiss(taskId);
  });
}

function createOperationTaskId() {
  if (globalThis.crypto && globalThis.crypto.randomUUID) return globalThis.crypto.randomUUID();
  _operationTaskSequence += 1;
  return 'rhfiles-' + Date.now() + '-' + _operationTaskSequence;
}

function formatOperationDuration(seconds) {
  const value = Math.max(0, Math.round(Number(seconds) || 0));
  if (value < 60) return t('tasks.seconds', {count: value});
  if (value < 3600) return t('tasks.minutes', {count: Math.ceil(value / 60)});
  const hours = Math.floor(value / 3600);
  const minutes = Math.ceil((value % 3600) / 60);
  return minutes ? t('tasks.hoursMinutes', {hours, minutes}) : t('tasks.hours', {count: hours});
}

function operationStatusText(task) {
  if (task.status === 'complete') return t('tasks.complete');
  if (task.status === 'failed') return t('tasks.failed');
  if (task.status === 'warning') return t('tasks.attention');
  if (task.status === 'cancelled') return t('tasks.cancelled');
  if (task.cancelRequested) return t('tasks.cancelling');
  if (task.backendStatus === 'calculating') return t('tasks.calculating');
  if (task.backendStatus === 'preparing') return t('tasks.preparing');
  if (task.backendStatus === 'cleaning') return t('tasks.finishing');
  return '';
}

function renderOperationCenter() {
  const center = document.getElementById('operation-center');
  const list = document.getElementById('operation-task-list');
  if (!center || !list) return;
  const tasks = Array.from(_operationTasks.values())
    .sort(function(left, right) { return right.createdAt - left.createdAt; });
  center.hidden = tasks.length === 0;
  center.classList.toggle('collapsed', _operationCenterCollapsed);
  const toggle = document.getElementById('operation-center-toggle');
  if (toggle) {
    toggle.setAttribute('aria-expanded', String(!_operationCenterCollapsed));
    toggle.title = _operationCenterCollapsed ? t('tasks.expand') : t('tasks.collapse');
  }
  const activeCount = tasks.filter(function(task) { return task.status === 'running'; }).length;
  const failedCount = tasks.filter(function(task) {
    return task.status === 'failed' || task.status === 'warning';
  }).length;
  const finishedCount = tasks.length - activeCount;
  const summaryParts = [];
  if (activeCount) summaryParts.push(t('tasks.activeCount', {count: activeCount}));
  if (failedCount) summaryParts.push(t('tasks.failedCount', {count: failedCount}));
  if (!activeCount && !failedCount && finishedCount) {
    summaryParts.push(t('tasks.finishedCount', {count: finishedCount}));
  }
  const summary = document.getElementById('operation-center-summary');
  if (summary) summary.textContent = summaryParts.join(' · ') || t('tasks.noActive');
  const clear = document.getElementById('operation-center-clear');
  if (clear) clear.hidden = finishedCount === 0;

  // A progress event may arrive between pointerdown and pointerup. Keep
  // the original button mounted, including when a different task advances.
  const previous = new Map(Array.from(list.children, card => [card.dataset.taskId, card]));
  tasks.forEach(function(task, index) {
    const old = previous.get(String(task.id));
    previous.delete(String(task.id));
    const card = old || document.createElement('article');
    const refs = card.taskParts || (card.taskParts = {});
    const part = (key, tag='div') => refs[key] || (refs[key] = document.createElement(tag));
    card.className = 'operation-task ' + task.status;
    card.dataset.taskId = task.id;

    const heading = part('heading', 'div');
    heading.className = 'operation-task-row';
    const state = part('state', 'span');
    state.className = 'operation-task-state';
    state.setAttribute('aria-hidden', 'true');
    const title = part('title', 'span');
    title.className = 'operation-task-title';
    title.textContent = task.title;
    title.title = task.title;
    const percent = part('percent', 'span');
    percent.className = 'operation-task-percent';
    const isIndeterminate = task.status === 'running' && task.indeterminate;
    percent.textContent = isIndeterminate
      ? '…'
      : Math.max(0, Math.min(100, Math.round(task.percentage || 0))) + '%';
    if (!old) heading.append(state, title, percent);
    if (task.status !== 'running') {
      const dismiss = part('dismiss', 'button');
      dismiss.className = 'operation-task-dismiss';
      dismiss.type = 'button';
      dismiss.title = t('tasks.dismiss');
      dismiss.setAttribute('aria-label', dismiss.title);
      if (!dismiss.parentNode) {
        dismiss.innerHTML = '<svg viewBox="0 0 16 16" fill="none"><path d="M4 4l8 8m0-8-8 8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>';
        RHFilesUI.listen(dismiss,'click', function() { dismissOperationTask(task.id); },undefined,"src.js.task-center.renderOperationCenter.1d3a1c1ff565");
        heading.appendChild(dismiss);
      }
    } else if (refs.dismiss) {
      refs.dismiss.remove();
      delete refs.dismiss;
    }
    if (!old) card.appendChild(heading);

    const statusText = operationStatusText(task);
    const current = part('current', 'div');
    current.className = 'operation-task-current';
    current.textContent = task.currentName || statusText || t('tasks.waiting');
    current.title = task.currentPath || current.textContent;
    if (!old) card.appendChild(current);

    const countParts = [];
    if (task.totalItems > 1) {
      countParts.push(t('tasks.itemCount', {
        current: Math.min(task.currentIndex || 1, task.totalItems),
        total: task.totalItems,
      }));
    }
    if (task.totalEntries > 0) {
      countParts.push(t('tasks.entryCount', {
        completed: Math.min(task.entriesCompleted || 0, task.totalEntries),
        total: task.totalEntries,
      }));
    } else if (task.backendStatus === 'calculating' && task.entriesCompleted > 0) {
      countParts.push(t('tasks.scannedCount', {count: task.entriesCompleted}));
    }
    if (statusText && task.currentName) countParts.push(statusText);
    const counts = part('counts', 'div');
    counts.className = 'operation-task-counts';
    counts.hidden = !countParts.length;
    counts.textContent = countParts.join(' · ');
    if (!old) card.appendChild(counts);

    const barContainer = part('barContainer', 'div');
    barContainer.className = 'progress-bar-container';
    const bar = part('bar', 'div');
    bar.className = 'progress-bar' + (isIndeterminate ? ' indeterminate' : '');
    bar.style.width = Math.max(0, Math.min(100, task.percentage || 0)) + '%';
    if (!old) {
      barContainer.appendChild(bar);
      card.appendChild(barContainer);
    }

    const stats = part('stats', 'div');
    stats.className = 'operation-task-stats';
    const bytes = part('bytes', 'span');
    bytes.textContent = task.totalBytes > 0
      ? fmtSize(task.bytesTransferred || 0) + ' / ' + fmtSize(task.totalBytes)
      : task.backendStatus === 'calculating' && task.bytesTransferred > 0
        ? t('tasks.scannedSize', {size: fmtSize(task.bytesTransferred)})
        : '';
    const speed = part('speed', 'span');
    speed.textContent = task.speed > 0 ? fmtSize(task.speed) + '/s' : '';
    const eta = part('eta', 'span');
    eta.textContent = task.etaSeconds > 0 && task.status === 'running'
      ? t('tasks.remaining', {time: formatOperationDuration(task.etaSeconds)})
      : '';
    if (!old) {
      stats.append(bytes, speed, eta);
      card.appendChild(stats);
    }

    if (task.error) {
      const error = part('error', 'div');
      error.className = 'operation-task-error';
      error.textContent = task.error;
      if (!error.parentNode) card.appendChild(error);
    } else if (refs.error) refs.error.remove();
    if (task.status === 'running' && task.cancellable) {
      const actions = part('actions', 'div');
      actions.className = 'operation-task-actions';
      const cancelButton = part('cancel', 'button');
      cancelButton.className = 'dialog-btn operation-task-cancel';
      cancelButton.type = 'button';
      cancelButton.textContent = task.cancelRequested ? t('tasks.cancelling') : t('btn.cancel');
      cancelButton.disabled = !!task.cancelRequested;
      if (!cancelButton.parentNode) {
        RHFilesUI.listen(cancelButton,'click', function() { cancelOperation(task.id); },undefined,"src.js.task-center.renderOperationCenter.1198d5138990");
        actions.appendChild(cancelButton);
      }
      if (!actions.parentNode) card.appendChild(actions);
    } else if (refs.actions) refs.actions.remove();
    if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
  });
  for (const stale of previous.values()) stale.remove();
}

function toggleOperationCenter(forceExpanded) {
  _operationCenterCollapsed = typeof forceExpanded === 'boolean'
    ? !forceExpanded
    : !_operationCenterCollapsed;
  localStorage.setItem(
    'rhfiles-operation-center-collapsed',
    _operationCenterCollapsed ? '1' : '0'
  );
  renderOperationCenter();
}

function dismissOperationTask(taskId) {
  const task = _operationTasks.get(taskId);
  if (!task || task.status === 'running') return;
  clearOperationAutoDismiss(taskId);
  _operationTasks.delete(taskId);
  if (_legacyProgressTaskId === taskId) _legacyProgressTaskId = null;
  renderOperationCenter();
}

function clearFinishedOperationTasks() {
  _operationTasks.forEach(function(task, taskId) {
    if (task.status !== 'running') {
      clearOperationAutoDismiss(taskId);
      _operationTasks.delete(taskId);
    }
  });
  if (_legacyProgressTaskId && !_operationTasks.has(_legacyProgressTaskId)) {
    _legacyProgressTaskId = null;
  }
  renderOperationCenter();
}

function setupProgressListener() {
  const listen = window.__TAURI_INTERNALS__?.event?.listen || window.__TAURI__?.event?.listen;
  if (!listen) return;
  listen('op-progress', function(event) {
    if (event.payload) updateProgress(event.payload);
  }).catch(() => {});
  listen('update-progress', function(event) {
    if (!event.payload) return;
    if (typeof updateDownloadProgress === 'function') updateDownloadProgress(event.payload);
  }).catch(() => {});
}

function showProgress(title, options) {
  options = options || {};
  const taskId = options.taskId || createOperationTaskId();
  const existing = _operationTasks.get(taskId);
  const totalItems = Math.max(1, Number(options.totalItems) || (existing && existing.totalItems) || 1);
  const currentIndex = Math.max(1, Number(options.currentIndex) || (existing && existing.currentIndex) || 1);
  const basePercentage = totalItems > 1 ? ((currentIndex - 1) / totalItems) * 100 : 0;
  const task = {
    id: taskId,
    title: title,
    status: 'running',
    backendStatus: options.indeterminate ? 'preparing' : 'progress',
    indeterminate: !!options.indeterminate,
    cancellable: options.cancellable !== false,
    cancelRequested: existing ? !!existing.cancelRequested : false,
    percentage: options.keepProgress && existing ? existing.percentage : basePercentage,
    currentName: options.currentName || (existing && existing.currentName) || '',
    currentPath: options.currentPath || (existing && existing.currentPath) || '',
    currentIndex: currentIndex,
    totalItems: totalItems,
    aggregateProgress: !!options.aggregateProgress,
    bytesTransferred: 0,
    totalBytes: 0,
    entriesCompleted: 0,
    totalEntries: 0,
    speed: 0,
    etaSeconds: 0,
    error: '',
    createdAt: existing ? existing.createdAt : Date.now(),
    updatedAt: Date.now(),
  };
  clearOperationAutoDismiss(taskId);
  _operationTasks.set(taskId, task);
  _legacyProgressTaskId = taskId;
  renderOperationCenter();
  return taskId;
}

function isOperationCancellationRequested(taskId) {
  const task = _operationTasks.get(taskId);
  return !!task && (task.cancelRequested || task.status === 'cancelled');
}

function updateProgress(data, explicitTaskId) {
  data = data || {};
  const taskId = data.operationId || explicitTaskId || _legacyProgressTaskId;
  if (!taskId) return;
  const task = _operationTasks.get(taskId);
  // App-wide events reach every RHFiles window; only the originating window
  // has a matching task card.
  if (!task) return;
  const sourcePercentage = Math.max(0, Math.min(100, Number(data.percentage) || 0));
  if (Number(data.batchTotal) > 0) task.totalItems = Number(data.batchTotal);
  if (Number(data.batchIndex) > 0) task.currentIndex = Number(data.batchIndex);
  task.percentage = task.totalItems > 1 && !task.aggregateProgress
    ? Math.min(100, ((task.currentIndex - 1) + sourcePercentage / 100) / task.totalItems * 100)
    : sourcePercentage;
  task.backendStatus = data.status || 'progress';
  task.indeterminate = (task.backendStatus === 'calculating' || task.backendStatus === 'preparing')
    && !(Number(data.totalBytes) > 0 || Number(data.totalEntries) > 0);
  if (task.backendStatus === 'cleaning') task.indeterminate = false;
  if (data.currentName) task.currentName = String(data.currentName);
  if (data.currentPath) task.currentPath = String(data.currentPath);
  task.bytesTransferred = Math.max(0, Number(data.bytesTransferred) || 0);
  task.totalBytes = Math.max(0, Number(data.totalBytes) || 0);
  task.entriesCompleted = Math.max(0, Number(data.entriesCompleted) || 0);
  task.totalEntries = Math.max(0, Number(data.totalEntries) || 0);
  task.speed = Math.max(0, Number(data.speed) || 0);
  task.etaSeconds = task.speed > 0 && task.totalBytes > task.bytesTransferred
    ? (task.totalBytes - task.bytesTransferred) / task.speed
    : 0;
  task.updatedAt = Date.now();
  if (task.backendStatus === 'cancelled') task.status = 'cancelled';
  renderOperationCenter();
}

function completeOperationTask(taskId, options) {
  options = options || {};
  const task = _operationTasks.get(taskId);
  if (!task) return;
  task.status = options.status || 'complete';
  task.backendStatus = task.status;
  task.indeterminate = false;
  task.cancellable = false;
  task.cancelRequested = false;
  if (task.status === 'complete') task.percentage = 100;
  if (options.currentName !== undefined) task.currentName = options.currentName;
  task.error = options.error ? String(options.error) : '';
  task.updatedAt = Date.now();
  renderOperationCenter();
  if (task.status === 'complete') scheduleOperationAutoDismiss(taskId);
  else clearOperationAutoDismiss(taskId);
  if(typeof resumeAutomaticUpdate==='function')queueMicrotask(resumeAutomaticUpdate);
}

function failOperationTask(taskId, errors) {
  const values = (Array.isArray(errors) ? errors : [errors]).filter(function(value) {
    return value !== undefined && value !== null && String(value);
  });
  completeOperationTask(taskId, {
    status: 'failed',
    error: values.map(String).join('\n'),
  });
}

function cancelOperationTask(taskId, detail) {
  completeOperationTask(taskId, {status: 'cancelled', error: detail || ''});
}

function hideProgress(taskId, options) {
  const resolvedId = taskId || _legacyProgressTaskId;
  options = options || {};
  if (!resolvedId) return;
  if (options.error) failOperationTask(resolvedId, options.error);
  else if (options.cancelled) cancelOperationTask(resolvedId, options.detail);
  else completeOperationTask(resolvedId, options);
}

async function cancelOperation(taskId) {
  const resolvedId = taskId || _legacyProgressTaskId;
  const task = resolvedId ? _operationTasks.get(resolvedId) : null;
  if (!task || task.status !== 'running' || task.cancelRequested) return;
  task.cancelRequested = true;
  task.backendStatus = 'cancelling';
  renderOperationCenter();
  try {
    await call('cancel_operation', {operationId: resolvedId});
  } catch (error) {
    failOperationTask(resolvedId, error);
  }
}

async function loadInterruptedOperationReports() {
  let reports = [];
  try {
    reports = await call('recover_interrupted_operations', {});
  } catch (error) {
    return;
  }
  (Array.isArray(reports) ? reports : []).forEach(function(report) {
    let operation = t('status.deleting');
    if (report.operation === 'move') operation = t('status.moving');
    else if (report.operation === 'copy') operation = t('status.copying');
    else if (report.operation === 'deletePermanent') operation = t('status.deletingPermanently');
    const taskId = 'recovered-' + (report.operationId || createOperationTaskId());
    const outcomeKey = 'tasks.recovery.' + report.outcome;
    const localized = t(outcomeKey, {
      source: displayPath(report.source || ''),
      destination: displayPath(report.destination || ''),
      completed: report.completedItems || 0,
      total: report.totalItems || 0,
    });
    const detail = localized === outcomeKey ? String(report.detail || '') : localized;
    _operationTasks.set(taskId, {
      id: taskId,
      title: t('tasks.interruptedTitle', {operation: operation.replace(/\.{3}$/, '')}),
      status: report.outcome === 'recoveryFailed' ? 'failed' : 'warning',
      backendStatus: 'warning',
      indeterminate: false,
      cancellable: false,
      cancelRequested: false,
      percentage: report.outcome === 'partialRemoved' ? 0 : 100,
      currentName: report.source
        ? String(report.source).split(/[\\/]/).pop()
        : t('tasks.recovered'),
      currentPath: report.source || report.destination || '',
      currentIndex: 1,
      totalItems: 1,
      aggregateProgress: true,
      bytesTransferred: 0,
      totalBytes: 0,
      entriesCompleted: 0,
      totalEntries: 0,
      speed: 0,
      etaSeconds: 0,
      error: detail,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
  });
  if (reports.length) {
    _operationCenterCollapsed = false;
    renderOperationCenter();
  }
}
