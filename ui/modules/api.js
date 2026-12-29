import { state }                                                  from './state.js';
import { setLoading, showError, clearError, renderResults, renderHistory, updateStatusLight } from './render.js';
import { evmInputs }                                             from './evm.js';
import { showReportPreview }                                     from './preview.js';
import { getSavedMode }                                          from './appearance.js';
import { CAL_SECTIONS, WEATHER_SECTIONS, hasWeatherResult, selectedCalendars } from './calendar.js';
import { lagExportFilter, dngLiveModule, wdLiveModule, LIVE_EXPORTS }                      from './audit.js';
import { fmtDate, escapeHtml, dateText }                                   from './format.js';
import { baselineApprox, baselineApproxLine }                    from './baseline.js';
import { overviewGroupKey, overviewHideZero, overviewHideNoCode, wbsCriticalMode } from './overview.js';
import { ganttCodeColumn, ganttCodeFilter }                      from './gantt.js';

async function apiFetch(path, options) {
  const resp = await fetch(`http://localhost:${state.serverPort}/${path}`, options);
  if (!resp.ok) throw new Error(`Server error ${resp.status}`);
  return resp.json();
}

// showSpinner: show the browse-card spinner (true for Browse/drag-drop, false for history opens)
// A different schedule is on screen: drop every comparison / report the session still holds for
// the previous one (the files picked for it included), so no feature opens showing earlier work.
// Each feature module clears its own picks on the 'controlyx:new-schedule' event.
export function resetSessionWork() {
  state.compareReport       = null;
  state.compareBaselineName = null;
  state.revcompareReport    = null;
  state.revcompareRev0      = null;
  state.revcompareRev1      = null;
  state.revcompareTab       = 'summary';
  state.narrativeDoc        = null;
  try { document.dispatchEvent(new CustomEvent('controlyx:new-schedule')); } catch { /* no DOM (tests) */ }
}

export async function importFile(filePath, { showSpinner = true, onLoaded = null } = {}) {
  clearError();
  if (showSpinner) setLoading(true);
  try {
    const data = await apiFetch('api/parse', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      // fresh_start (comment 86): Browse / drag-drop is a NEW import — nothing typed or compared
      // for an earlier import of this project comes back with it.
      body:    JSON.stringify({ path: filePath, overrides_path: null, fresh_start: true }),
    });
    if (!data.ok) { showError(data.error || 'Parse failed.'); return data; }
    state.currentResult      = data.result;
    state.currentXmlPath     = filePath;
    state.currentCachedPath  = data.cached_path || null;
    state.currentSnapshotId  = data.snapshot_id || null;
    resetSessionWork();
    // `onLoaded` lets a caller (the AI Chat) reuse the whole parse+state+history path but
    // stay in its own view — sending a P6 file inside the chat should NOT jump to the EVM
    // results panel. It still lights the menu-bar status light so the app stays consistent.
    if (onLoaded) { updateStatusLight(data.result); onLoaded(data); }
    else { renderResults(data.result, filePath, { previousImport: data.previous_import || null }); }
    await loadHistory();
    return data;
  } catch {
    showError('Could not reach the local server. Try restarting the app.');
  } finally {
    if (showSpinner) setLoading(false);
  }
}

// Recent Projects: retried with backoff (the first call runs while the app is still
// starting); if it still fails, the table says WHY with a Retry button instead of staying
// silently empty (startup audit DB-1). A DAMAGED history database (S3) is not retried —
// it will not heal — the row offers to set it aside and start fresh (a backup is kept).
const HISTORY_RETRY_MS = [500, 1500, 4000];
export const DB_FIX_LABEL = 'Set the damaged database aside and start fresh (a backup is kept)';

async function fetchHistory() {
  const resp = await fetch(`http://localhost:${state.serverPort}/api/history`);
  if (resp.ok) return resp.json();
  let info = null;
  try { info = await resp.json(); } catch { /* not JSON */ }
  const err = new Error((info && info.error) || `Server error ${resp.status}`);
  err.info = info;
  throw err;
}

export function historyIsDamaged(info) {
  return !!(info && (info.damaged || (info.db && info.db.status === 'damaged')));
}

export async function loadHistory({ retries = HISTORY_RETRY_MS.length } = {}) {
  for (let i = 0; ; i++) {
    try {
      const history = await fetchHistory();
      renderHistory(history);
      return history;
    } catch (err) {
      const damaged = historyIsDamaged(err && err.info);
      if (i >= retries || damaged) { renderHistoryUnavailable(err); return null; }
      await new Promise(r => setTimeout(r, HISTORY_RETRY_MS[Math.min(i, HISTORY_RETRY_MS.length - 1)]));
    }
  }
}

// the page-wide notice (startup guard) set the damaged file aside -> show the fresh list
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('cx-db-recovered', () => { loadHistory({ retries: 1 }); });
}

function renderHistoryUnavailable(err) {
  const tbody = document.getElementById('recent-tbody');
  if (!tbody) return;
  const totalEl = document.getElementById('recent-total');
  if (totalEl) totalEl.textContent = 'unavailable';
  const info = err && err.info;
  const damaged = historyIsDamaged(info);
  const reason = (info && info.error) ? info.error
    : 'the app’s local server did not answer';
  tbody.innerHTML = '<tr class="empty-row"><td colspan="6">Couldn’t load recent projects — '
    + `<span class="recent-error">${escapeHtml(reason)}</span>. `
    + (damaged
      ? 'The project history database is damaged. '
        + `<button type="button" class="btn-primary" id="recent-recover">${escapeHtml(DB_FIX_LABEL)}</button> `
      : '')
    + '<button type="button" class="btn-secondary" id="recent-retry">Retry</button></td></tr>';
  const b = document.getElementById('recent-retry');
  if (b) b.addEventListener('click', () => { b.disabled = true; loadHistory({ retries: 1 }); });
  const fix = document.getElementById('recent-recover');
  if (fix) fix.addEventListener('click', () => recoverDamagedHistory(fix));
  // the page-wide notice explains it too (once), with the same button
  if (damaged && window.__cxStartup && typeof window.__cxStartup.notice === 'function'
      && !document.getElementById('cx-db-notice')) {
    try { window.__cxStartup.notice({ db: info.db || { status: 'damaged', detail: info.error } }); } catch { /* optional */ }
  }
}

async function recoverDamagedHistory(btn) {
  btn.disabled = true;
  btn.textContent = 'Setting the damaged database aside…';
  let res = null;
  try {
    const resp = await fetch(`http://localhost:${state.serverPort}/api/db/recover`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    res = await resp.json();
  } catch (e) { res = { ok: false, error: String(e && e.message || e) }; }
  if (res && res.ok) {
    const n = document.getElementById('cx-db-notice');
    if (n && n.parentNode) n.parentNode.removeChild(n);
    if (window.__cxStartup && typeof window.__cxStartup.notice === 'function') {
      try { window.__cxStartup.notice({ db: { status: 'recovered', backup: res.backup, salvaged: res.salvaged } }); } catch { /* optional */ }
    }
    await loadHistory({ retries: 1 });
    return res;
  }
  btn.disabled = false;
  btn.textContent = DB_FIX_LABEL;
  const row = btn.closest ? btn.closest('td') : null;
  if (row) {
    const p = document.createElement('div');
    p.className = 'recent-error';
    p.textContent = 'It could not be set aside: ' + ((res && (res.error || res.message)) || 'no answer')
      + '. Close every other copy of the app and try again.';
    row.appendChild(p);
  }
  return res;
}

class ButtonState {
  // el may be null when a report action is triggered from the global File menu
  // (the per-module buttons were removed) — every method no-ops without an element.
  constructor(el, idleText) { this.el = el; this.idleText = idleText; }
  loading(text)               { if (this.el) { this.el.disabled = true;  this.el.textContent = text; } }
  reset()                     { if (this.el) { this.el.disabled = false; this.el.textContent = this.idleText; } }
  success(text, delay = 2500) { if (this.el) { this.el.textContent = text; setTimeout(() => this.reset(), delay); } }
}

export async function loadProject(projectId, filePath, cachedPath) {
  clearError();
  try {
    const data = await apiFetch('api/project/load', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ project_id: projectId }),
    });
    if (!data.ok) { showError(data.error || 'Load failed.'); return; }
    state.currentResult      = data.result;
    state.currentXmlPath     = filePath   || data.original_path || '';
    state.currentCachedPath  = cachedPath || data.cached_path   || null;
    state.currentSnapshotId  = data.snapshot_id || null;
    resetSessionWork();                // a different project invalidates any prior comparison
    renderResults(data.result, state.currentXmlPath || cachedPath || '');
  } catch {
    showError('Could not reach the local server. Try restarting the app.');
  }
}

export async function deleteProject(projectId) {
  return apiFetch('api/project/delete', {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ project_id: projectId }),
  });
}

function moduleMeta() {
  const r = state.currentResult || {};
  const file = (state.currentXmlPath || '').split(/[\\/]/).pop();
  return {
    project_name: r.project_name || 'Schedule',
    data_date:    r.data_date || '',
    source_file:  file,
    report_date:  dateText(new Date()),
  };
}

// Why a Schedule Health export cannot run yet — a schedule IS open on the milestone step, so
// "open a schedule" misled (comment 43).
function noModuleMessage() {
  if (!state.currentSnapshotId) return 'Open a schedule and pick a module first.';
  if (state.currentView === 'audit') {
    return 'Run Schedule Health first — enter your contract milestones and press Run Schedule Health Review (Ctrl+↵), then export.';
  }
  return 'Run this check first, then export.';
}

export async function exportExcel(btnId = 'excel-btn') {
  if (!state.currentSnapshotId || !state.currentModule) { showError(noModuleMessage()); return; }
  const _el = document.getElementById(btnId);
  const btn = new ButtonState(_el, _el ? _el.textContent : 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path(`${state.currentModule}_findings.xlsx`, 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const excelBody = { snapshot_id: state.currentSnapshotId, module: state.currentModule, output_path: outputPath };
    if (state.currentModule === 'lag_lead') {
      const { visible_keys, caption, justifications } = lagExportFilter();
      if (Array.isArray(visible_keys)) excelBody.lag_visible_keys = visible_keys;
      if (caption) excelBody.lag_filter_caption = caption;
      if (justifications && Object.keys(justifications).length) excelBody.lag_justifications = justifications;
    }
    if (state.currentModule === 'dangling') {
      const live = dngLiveModule();                  // comment 82: the workbook matches the screen
      if (live) excelBody.dangling_live = live;
    }
    if (state.currentModule === 'whole_day') {
      const live = wdLiveModule();                   // the workbook matches the screen after fixes
      if (live) excelBody.whole_day_live = live;
    }
    if (LIVE_EXPORTS[state.currentModule]) {         // any other check: the workbook prints the screen
      const live = LIVE_EXPORTS[state.currentModule]();
      if (live) excelBody.live_module = live;
    }
    if (state.currentModule === 'hard_constraints') {
      // the milestones found in the schedule file are held on screen only (not stored) — send
      // them so the workbook lists them too
      const mc = (((state.currentResult || {}).audit_modules || {}).modules || {}).hard_constraints || {};
      if (Array.isArray(mc.baseline_milestones)) excelBody.baseline_milestones = mc.baseline_milestones;
    }
    const data = await apiFetch('api/export/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(excelBody),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

export async function generateModulePdf(btnId = 'pdf-btn-audit') {
  if (!state.currentSnapshotId || !state.currentModule) { showError(noModuleMessage()); return; }
  const _el = document.getElementById(btnId);
  const btn = new ButtonState(_el, _el ? _el.textContent : 'Generate PDF');
  btn.loading('Preparing preview…');
  const module = state.currentModule;
  const reqBody = { snapshot_id: state.currentSnapshotId, module, meta: moduleMeta() };

  // Lag Report: mirror the on-screen AutoFilter/search state into the PDF so the
  // preview and the saved file match what the planner is actually looking at.
  if (module === 'lag_lead') {
    const { visible_keys, caption, justifications } = lagExportFilter();
    if (Array.isArray(visible_keys)) reqBody.lag_visible_keys = visible_keys;
    if (caption) reqBody.lag_filter_caption = caption;
    if (justifications && Object.keys(justifications).length) reqBody.lag_justifications = justifications;
  }

  // Dangling: after fixes were applied on screen, the report prints the same figures (comment 82).
  if (module === 'dangling') {
    const live = dngLiveModule();
    if (live) reqBody.dangling_live = live;
  }
  if (module === 'whole_day') {
    const live = wdLiveModule();
    if (live) reqBody.whole_day_live = live;
  }
  if (LIVE_EXPORTS[module]) {                         // any other check: the report prints the screen
    const live = LIVE_EXPORTS[module]();
    if (live) reqBody.live_module = live;
  }

  // Summary PDF: send the health the screen is CURRENTLY showing so the PDF matches
  // exactly (incl. a Milestone Check the user just entered), plus the completion float
  // (from the CPLI module) for the headline stat.
  if (module === '__summary__' && state.currentModules) {
    reqBody.health = state.currentModules.health || null;
    const ck = ((state.currentModules.modules || {}).cpli || {}).kpis || {};
    reqBody.completion_float = ck.project_total_float_days;
  }

  // Report-content selector — the sections this check exposes + the remembered choice.
  // Fully generic: ANY module that carries a presentation.sections list gets the picker,
  // so every current and future feature inherits it automatically.
  const mod = (state.currentModules && state.currentModules.modules && state.currentModules.modules[module]) || {};
  let sections;
  if (module === '__summary__') {
    // The Summary is the roll-up, not a module, so it carries no presentation —
    // give it its own component registry so it inherits the picker like every check.
    const sh = (state.currentModules && state.currentModules.health) || {};
    const noAreas = !(((sh.problem_areas || {}).areas) || []).length;
    const noFixes = !((sh.fix_first) || []).length;
    sections = [
      { key: 'overview',    label: 'Overall score & verdict',       empty: false },
      { key: 'checks',      label: 'Checks status (donut)',         empty: false },
      { key: 'headline',    label: 'Headline stats',                empty: false },
      { key: 'composition', label: 'Sub-feature scores × weights',  empty: false },
      { key: 'problems',    label: 'Where the problems are',        empty: noAreas },
      { key: 'fixes',       label: 'Fix these first',               empty: noFixes },
      { key: 'conclusion',  label: 'Conclusion',                    empty: false },
    ];
  } else {
    const useSelector = mod.presentation && Array.isArray(mod.presentation.sections);
    sections = useSelector ? mod.presentation.sections : null;
  }
  const storageKey = `p6_report_sections_${module}`;
  let selected = sections ? sections.filter(s => !s.empty).map(s => s.key) : null;
  if (sections) { try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (Array.isArray(saved)) selected = saved; } catch { /* default */ } }

  const mode = getSavedMode();                        // the saved appearance mode (one of the 6)
  const fetchPreview = async (keys, theme) => {
    const data = await apiFetch('api/report/module', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...reqBody, preview: true, sections: keys || undefined, theme: theme || mode }),
    });
    return (data.ok && data.html) ? data.html : null;
  };

  try {
    const html = await fetchPreview(selected, mode);
    btn.reset();
    if (!html) { showError('Preview failed — please retry.'); return; }
    // Each check (Lag, Out-of-Sequence, Float…) exports under ITS OWN name, not the review's:
    // the Word running header, the Excel title and the save file name all come from these.
    const featureName = module === '__summary__' ? 'Schedule Health Review' : (mod.name || module);
    showReportPreview({
      title: 'Report — Schedule Health Review', subtitle: mod.name || module, html,
      sections, selected, storageKey, initialMode: mode,
      feature: featureName,
      // the Summary has no workbook of its own; each check exports its findings workbook
      exports: module === '__summary__' ? ['pdf', 'docx', 'html'] : ADOPTED_EXPORTS,
      onExcel: module === '__summary__' ? undefined : () => exportExcel(btnId === 'pdf-btn-audit' ? 'excel-btn' : _siblingExcelBtn(btnId)),
      exportName: `${module.replace(/^_+|_+$/g, '') || 'summary'}_report`,
      meta: {
        project: reqBody.meta.project_name,
        // '2025-12-11 08:00:00' → '11 Dec 2025' (the raw report-head text is not a date a planner reads)
        data_date: reqBody.meta.data_date ? fmtDate(String(reqBody.meta.data_date).slice(0, 10) + 'T00:00:00') : '',
      },
      onRerender:    (keys, theme) => fetchPreview(keys, theme),
      onThemeChange: (theme, keys) => fetchPreview(keys, theme),
      onSave: (m, keys) => _savePdf('api/report/module', { ...reqBody, theme: m, sections: keys }, `${module}_report.pdf`, 'pdf'),
    });
  } catch {
    showError('Preview failed. Check the schedule and try again.');
    btn.reset();
  }
}

// The full export bar (PDF · Word · HTML · Excel). Every report offers it (owner comment 2):
// Word and HTML are made from the previewed report itself (charts as pictures — the server
// marks them, p6_export.auto_visuals); Excel is the feature's own complete workbook when it
// has one (onExcel), else the sheet-per-section extract of the previewed report.
const ADOPTED_EXPORTS = ['pdf', 'docx', 'html', 'xlsx'];
// 'lag-pdf-btn' → 'lag-excel-btn', 'oos-pdf-btn' → 'oos-excel-btn' (the check's own Excel button)
const _siblingExcelBtn = (pdfBtnId) => String(pdfBtnId || '').replace('-pdf-btn', '-excel-btn') || 'excel-btn';

// Shared "Save as PDF" from a preview: pick a path, POST the same body with output_path.
// Returns true on success (preview closes), false if the user cancelled or it failed.
async function _savePdf(route, reqBody, defaultName, ext) {
  const outputPath = await window.pywebview.api.choose_save_path(defaultName, ext);
  if (!outputPath) return false;
  const data = await apiFetch(route, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify({ ...reqBody, output_path: outputPath }),
  });
  if (!data.ok) { showError(`PDF generation failed: ${data.error}`); return false; }
  return true;
}

function _evmReportBody() {
  const r = state.currentResult || {};
  const inputs = evmInputs();
  // Engineering for the PDF: E1 rows if uploaded, else the P6 rows as-is — the
  // report renders the four P6 columns (Planned/Actual SUB, Planned/Actual APP) itself.
  let engineering = null;
  if (r.engineering_e1 && r.engineering_e1.length) {
    engineering = { mode: 'E1', rows: r.engineering_e1 };
  } else if (r.engineering_p6 && r.engineering_p6.length) {
    engineering = { mode: 'P6', rows: r.engineering_p6 };
  }
  const meta = {
    project_name: r.project_name || 'Schedule', data_date: (r.data_date || '').slice(0, 10),
    report_date: dateText(new Date()),
    source_file: (state.currentXmlPath || '').split(/[\\/]/).pop(),
    baseline_finish: r.baseline_finish, expected_finish: r.expected_finish,
  };
  return {
    xml_path: state.currentXmlPath, cached_path: state.currentCachedPath,
    baseline_path: state.baselinePath || null,
    meta, weights: inputs.weights, actual_cost: inputs.actualCost,
    dimension: inputs.gap && inputs.gap.dimension, engineering,
  };
}

export async function exportCalendarExcel() {
  if (!state.currentSnapshotId) { showError('Open a schedule first.'); return; }
  const btn = new ButtonState(document.getElementById('cal-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('calendar_audit.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/export/calendar_excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ snapshot_id: state.currentSnapshotId, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

export async function exportWeatherExcel() {
  if (!state.currentSnapshotId) { showError('Open a schedule first.'); return; }
  if (!hasWeatherResult()) { showError('Pick the Project Type and the Location, then click Apply & Recalculate — the report prints the result shown on screen.'); return; }
  const btn = new ButtonState(document.getElementById('weather-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('bad_weather.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/export/weather_excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ snapshot_id: state.currentSnapshotId, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// ── Calendar Audit — weather / location / settings ────────────────────────
export async function geocodePlace(q) {
  try {
    return await apiFetch('api/geocode', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q }),
    });
  } catch { return { ok: false, error: 'The app could not reach its own local service — try the search again.' }; }
}

// Reverse-geocode a dropped/dragged pin → a friendly place name.
export async function reverseGeocode(lat, lon) {
  try {
    return await apiFetch('api/geocode', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lat, lon }),
    });
  } catch { return { ok: false, error: 'The app could not reach its own local service.' }; }
}

export async function computeWeather(lat, lon, placeName, thresholds, siteType) {
  return apiFetch('api/weather', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      snapshot_id: state.currentSnapshotId, xml_path: state.currentXmlPath,
      cached_path: state.currentCachedPath, lat, lon, place_name: placeName,
      thresholds: thresholds || null, site_type: siteType || null,
    }),
  });
}

export async function saveCalendarSettings(patch) {
  return apiFetch('api/calendar/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      snapshot_id: state.currentSnapshotId, xml_path: state.currentXmlPath,
      cached_path: state.currentCachedPath, ...patch,
    }),
  });
}

export async function generateCalendarPdf() {
  if (!state.currentSnapshotId) { showError('Open a schedule first.'); return; }
  const btn = new ButtonState(document.getElementById('cal-pdf-btn'), 'Generate Calendar Audit PDF');
  btn.loading('Preparing preview…');
  // The in-preview "Report contents" picker toggles sections LIVE: every tick re-renders the
  // iframe from the server (same route + sections list), and the Save honours the ticks — so
  // Preview = PDF = Print. Mirrors the module/EVM report flow (local fetchPreview + onRerender).
  const reqBody = { snapshot_id: state.currentSnapshotId, meta: moduleMeta(), feature: 'calendar',
                    calendars: selectedCalendars() };
  const mode = getSavedMode();
  const sections = CAL_SECTIONS.map(([key, label]) => ({ key, label }));
  const storageKey = 'p6_report_sections_calendar';
  let selected = sections.map(s => s.key);
  try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (Array.isArray(saved)) selected = saved; } catch { /* default: all */ }
  const fetchPreview = async (keys, theme) => {
    const data = await apiFetch('api/report/calendar', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...reqBody, preview: true, sections: keys || null, theme: theme || mode }),
    });
    return (data.ok && data.html) ? data.html : null;
  };
  try {
    const html = await fetchPreview(selected, mode);
    btn.reset();
    if (!html) { showError('Preview failed — please retry.'); return; }
    showReportPreview({
      title: 'P6 Calendar Audit preview', subtitle: reqBody.meta.source_file, html, initialMode: mode,
      sections, selected, storageKey,
      feature: 'P6 Calendar Audit', exportName: 'P6_Calendar_Audit',
      meta: { project: reqBody.meta.project_name },   // data date: read from the report head (same text as the PDF)
      exports: ADOPTED_EXPORTS, onExcel: () => exportCalendarExcel(),   // Excel = the complete Calendar workbook (Summary, monthly working time, issues)
      onRerender:    (keys, theme) => fetchPreview(keys, theme),
      onThemeChange: (theme, keys) => fetchPreview(keys, theme),
      onSave: (m, sel) => _savePdf('api/report/calendar', { ...reqBody, theme: m, sections: sel || null }, 'P6_Calendar_Audit.pdf', 'pdf'),
    });
  } catch {
    showError('Preview failed. Check the schedule and try again.');
    btn.reset();
  }
}

// Feature 2 — Bad Weather effect on Forecast Finish PDF (weather-only report).
export async function generateWeatherPdf() {
  if (!state.currentSnapshotId) { showError('Open a schedule first.'); return; }
  if (!hasWeatherResult()) { showError('Pick the Project Type and the Location, then click Apply & Recalculate — the report prints the result shown on screen.'); return; }
  const btn = new ButtonState(document.getElementById('weather-pdf-btn'), 'Generate Bad-Weather PDF');
  btn.loading('Preparing preview…');
  // Live "Report contents" picker: every tick re-renders the iframe from the server (same
  // route + sections list) and the Save honours the ticks — Preview = PDF = Print. Same
  // fetchPreview + onRerender pattern as the module/EVM report flow.
  const reqBody = { snapshot_id: state.currentSnapshotId, meta: moduleMeta(), feature: 'weather' };
  const mode = getSavedMode();
  const sections = WEATHER_SECTIONS.map(([key, label]) => ({ key, label }));
  const storageKey = 'p6_report_sections_weather';
  let selected = sections.map(s => s.key);
  try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (Array.isArray(saved)) selected = saved; } catch { /* default: all */ }
  const fetchPreview = async (keys, theme) => {
    const data = await apiFetch('api/report/calendar', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...reqBody, preview: true, sections: keys || null, theme: theme || mode }),
    });
    return (data.ok && data.html) ? data.html : null;
  };
  try {
    const html = await fetchPreview(selected, mode);
    btn.reset();
    if (!html) { showError('Preview failed — please retry.'); return; }
    showReportPreview({
      title: 'Bad Weather report preview', subtitle: reqBody.meta.source_file, html, initialMode: mode,
      sections, selected, storageKey,
      feature: 'Bad Weather', exportName: 'Bad_Weather_Forecast',
      meta: { project: reqBody.meta.project_name },
      exports: ADOPTED_EXPORTS, onExcel: () => exportWeatherExcel(),
      onRerender:    (keys, theme) => fetchPreview(keys, theme),
      onThemeChange: (theme, keys) => fetchPreview(keys, theme),
      onSave: (m, sel) => _savePdf('api/report/calendar', { ...reqBody, theme: m, sections: sel || null }, 'Bad_Weather_Forecast.pdf', 'pdf'),
    });
  } catch {
    showError('Preview failed. Check the schedule and try again.');
    btn.reset();
  }
}

// EVM report sections — the Printing Selection picker, same generic mechanism the
// module reports use (keys match render_evm_report()'s gate). Engineering / PV-EV
// Gap are data-driven add-ons shown when present, so they aren't user-toggled here.
const EVM_SECTIONS = [
  { key: 'progress',  label: 'Project progress — planned vs actual' },
  { key: 'dashboard', label: 'Executive dashboard (KPIs)' },
  { key: 'value',     label: 'Planned Value vs Earned Value' },
  { key: 'category',  label: 'Category weights & overall progress' },
];

export async function generatePdf() {
  if (!state.currentXmlPath && !state.currentCachedPath) return;
  const btn = new ButtonState(document.getElementById('pdf-btn'), 'Generate EVM PDF');
  btn.loading('Preparing preview…');
  const reqBody = _evmReportBody();
  const mode = getSavedMode();
  const storageKey = 'p6_report_sections_evm';
  let selected = EVM_SECTIONS.map(s => s.key);
  try { const saved = JSON.parse(localStorage.getItem(storageKey) || 'null'); if (Array.isArray(saved)) selected = saved; } catch { /* default: all */ }
  const fetchPreview = async (keys, theme) => {
    const data = await apiFetch('api/report/evm', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ ...reqBody, preview: true, sections: keys || undefined, theme: theme || mode }),
    });
    return (data.ok && data.html) ? data.html : null;
  };
  try {
    // Preview first — render the report HTML and show it (with the section picker)
    // before writing any PDF.
    const html = await fetchPreview(selected, mode);
    btn.reset();
    if (!html) { showError('Preview failed — please retry.'); return; }
    showReportPreview({
      title: 'EVM report preview', subtitle: reqBody.meta.source_file, html,
      sections: EVM_SECTIONS, selected, storageKey, initialMode: mode,
      feature: 'Earned Value (EVM)', exportName: 'EVM_report',
      meta: { project: reqBody.meta.project_name },   // data date: read from the report head (same text as the PDF)
      exports: ADOPTED_EXPORTS,                       // report annotated (data-sec/data-part) → full export bar
      onRerender:    (keys, theme) => fetchPreview(keys, theme),
      onThemeChange: (theme, keys) => fetchPreview(keys, theme),
      onSave: (m, keys) => _savePdf('api/report/evm', { ...reqBody, theme: m, sections: keys }, 'EVM_report.pdf', 'pdf'),
    });
  } catch {
    showError('Preview failed. Check the schedule and try again.');
    btn.reset();
  }
}

// ── Per-feature Excel exports ─────────────────────────────────────────────────
// Each mirrors the feature's report/screen into a .xlsx via its /api/<id>/excel
// route (server rebuilds/presents the held result → shared write_sections_xlsx).
// Same exportCalendarExcel/exportWeatherExcel pattern: gate on state, drive the
// in-panel button via ButtonState, choose_save_path, POST, success/error.
// (Special Report has no function here by design — special.js owns its own
//  saveFile('xlsx') using the builder's selection state, which api.js can't see.)

// Earned Value (evm) — packs the held result + live inputs (weights, actual cost,
// PV-EV gap, engineering) + meta into the report the server mirrors to sheets.
export async function exportEvmExcel() {
  if (!state.currentResult) { showError('Open a schedule and Earned Value first.'); return; }
  const btn = new ButtonState(document.getElementById('evm-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('EVM_results.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const r = state.currentResult;
    const inputs = evmInputs();                 // {weights, actualCost, gap}
    let engineering = null;
    if (r.engineering_e1 && r.engineering_e1.length) {
      const ex = r.e1_extras || {};
      engineering = { mode: 'E1', rows: r.engineering_e1, overall: ex.overall, by_trade: ex.by_trade, gaps: ex.gaps };
    } else if (r.engineering_p6 && r.engineering_p6.length) {
      engineering = { mode: 'P6', rows: r.engineering_p6 };
    }
    const report = {
      result: r,
      weights: inputs.weights,
      actual_cost: inputs.actualCost,
      gap: inputs.gap || null,
      engineering,
      meta: {
        project_name: r.project_name || 'Schedule',
        data_date: (r.data_date || '').slice(0, 10),
        report_date: dateText(new Date()),
        source_file: (state.currentXmlPath || '').split(/[\\/]/).pop(),
        baseline_finish: r.baseline_finish, expected_finish: r.expected_finish,
      },
    };
    const data = await apiFetch('api/evm/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ report, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// Baseline Revision (revcompare) — posts the held comparison report; raw fetch +
// inline button toggle (verbatim from the feature spec) since it runs on user-
// assigned files, not the currently-imported schedule.
export async function exportRevcompareExcel() {
  const r = state.revcompareReport;
  if (!r) { showError('Run the comparison first, then export.'); return; }
  const outputPath = await window.pywebview.api.choose_save_path('Baseline_Revision_Comparison.xlsx', 'xlsx');
  if (!outputPath) return;
  const btn = document.getElementById('rc-export-xlsx');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  try {
    const resp = await fetch(`http://localhost:${state.serverPort}/api/revcompare/excel`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ report: r, output_path: outputPath }),
    });
    const data = await resp.json();
    if (!data.ok) showError(`Excel export failed: ${data.error || 'unknown error'}`);
  } catch {
    showError('Could not reach the local server to export the Excel.');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Export Excel'; }
  }
}

// Professional Dashboard (dash) — re-fetches the /api/dashboard read-model (DB
// read path, no re-parse), then posts that same dict for the workbook.
export async function exportDashboardExcel() {
  const btn = new ButtonState(document.getElementById('dash-export-xlsx'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    // Same source the screen renders — DB read path, no re-parse.
    const dash = await apiFetch('api/dashboard', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ snapshot_id: state.currentSnapshotId || null }),
    });
    if (!dash || !dash.ok) {
      showError(`Excel export failed: ${(dash && dash.error) || 'no dashboard data'}`); btn.reset(); return;
    }
    const outputPath = await window.pywebview.api.choose_save_path('professional_dashboard.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/dash/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ dashboard: dash, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// Baseline Narrative (narrative) — the whole REPORT as a workbook: one sheet per section, every
// table with all its rows (owner comment 29).
export async function exportNarrativeExcel() {
  if (!state.currentResult) { showError('Open a schedule first.'); return; }
  const btn = new ButtonState(document.getElementById('narr-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('baseline_narrative.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/narrative/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      // the report as generated on screen (when it has been) — else the server rebuilds it from the file
      body:    JSON.stringify({ snapshot_id: state.currentSnapshotId || null, doc: state.narrativeDoc || null,
        xml_path: state.currentXmlPath || '', cached_path: state.currentCachedPath || null, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// Project ▸ Overview (overview) — mirrors the on-screen summary/KPIs/category
// tables from the held result + meta.
export async function exportOverviewExcel() {
  if (!state.currentResult) { showError('Import a P6 schedule first.'); return; }
  const btn = new ButtonState(document.getElementById('ov-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('project_overview.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/overview/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ report: { result: state.currentResult, meta: moduleMeta(),
        progress_group: overviewGroupKey(),       // the 'Show by' grouping picked on screen
        hide_zero: overviewHideZero(),            // 'Hide Planned 0 % and Actual 0 %' as ticked on screen
        hide_no_code: overviewHideNoCode(),       // 'Hide (No code assigned)' as ticked on screen
        // '· approx' + the 'Baseline:' line exactly as the screen shows them (R2)
        baseline_approx: baselineApprox(state.currentResult, state.currentXmlPath),
        baseline_line: baselineApproxLine(state.currentResult, state.currentXmlPath) }, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// Project ▸ WBS (wbs) — posts the held pre-order WBS tree + selectable main
// branches (guarded: re-opened-from-DB projects may lack wbs_summary).
export async function exportWbsExcel() {
  const r = state.currentResult;
  if (!r || !(r.wbs_summary && r.wbs_summary.length)) {
    showError('Open the WBS view first — re-import the schedule if it shows no WBS breakdown.');
    return;
  }
  const btn = new ButtonState(document.getElementById('wbs-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('wbs_summary.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const report = {
      // the view on screen: every activity, or the critical activities only (P6's Critical filter)
      wbs_summary: (wbsCriticalMode() && (r.wbs_critical || []).length) ? r.wbs_critical : r.wbs_summary,
      wbs_main:    (wbsCriticalMode() && (r.wbs_critical || []).length)
        ? (r.wbs_main || []).filter((m) => r.wbs_critical.some((n) => n.id === m.id)) : r.wbs_main,
      project_name: r.project_name,
      data_date:   r.data_date,
      uncosted:    r.uncosted,
      // the milestones of each main WBS (its Milestone Progress chart in the report)
      milestones:  (r.activities || []).filter((x) => x.milestone).map((x) => ({
        id: x.id, name: x.name, wbs_top: x.wbs_top, wbs_top_id: x.wbs_top_id, baseline_finish: x.baseline_finish,
        planned_finish: x.planned_finish, finish: x.finish, finish_actual: x.finish_actual })),
      baseline_approx: baselineApprox(r, state.currentXmlPath),        // as the screen marks it (R2)
      baseline_line: baselineApproxLine(r, state.currentXmlPath),
    };
    const data = await apiFetch('api/wbs/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ report, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}

// Critical Activities (Gantt) (schedule) — posts the held slim per-activity list; the
// exporter groups it by top-level WBS exactly like the on-screen Gantt.
export async function exportScheduleExcel() {
  const r = state.currentResult;
  if (!r || !(r.activities && r.activities.length)) {
    showError(r ? 'This project has no activity timeline to export — import the schedule again to rebuild the Gantt.'
      : 'Import a P6 schedule and open Critical Activities (Gantt) first.'); return;
  }
  const btn = new ButtonState(document.getElementById('sched-excel-btn'), 'Export to Excel');
  btn.loading('Exporting…');
  try {
    const outputPath = await window.pywebview.api.choose_save_path('schedule_gantt.xlsx', 'xlsx');
    if (!outputPath) { btn.reset(); return; }
    const data = await apiFetch('api/schedule/excel', {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ result: { activities: r.activities, data_date: r.data_date, project_name: r.project_name,
        activity_count: r.activity_count, code_column: ganttCodeColumn(), code_filter: ganttCodeFilter(r), wbs_critical: r.wbs_critical }, output_path: outputPath }),
    });
    if (!data.ok) { showError(`Excel export failed: ${data.error}`); btn.reset(); }
    else          { btn.success('✓ Excel Saved'); }
  } catch {
    showError('Excel export failed. Check the output path and try again.');
    btn.reset();
  }
}
