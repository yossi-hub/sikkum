/* Notifications de l'application : Airtable reste la source, le rapport existant
 * reste responsable du contrôle des présences. Aucun nouveau contrôle planifié.
 */
(function (root, factory) {
  const feature = factory();
  if (typeof module === 'object' && module.exports) module.exports = feature;
  else root.LaviNotifications = feature;
})(typeof window === 'undefined' ? globalThis : window, function () {
  'use strict';

  const TABLE_NOTIFICATIONS = 'tblSGA8alJE5Reev4';
  const TABLE_CANDIDATURES = 'tbl6TtLej3NuJX3ea';
  const TABLE_HISTORY = 'tblaMErXMYZkVpyRD';
  const N = {
    key: 'fldgIP5cNkEC8zT9E', teacher: 'fld7IGRMcTaWT1K7U',
    type: 'fld7tFpIv13V9b9pe', source: 'fldMrlkJ2iPyDsD53',
    title: 'fldFYuRY1VXbVVSBA', detail: 'fldjy2TQ1RkBriSi3',
    data: 'fldTqnZpcpjdtzm9P', date: 'fldg3xnhx7w7iYEg1',
    read: 'fldFQ1qb22wDIO14z', closed: 'fldkHzcfha3sSQdmg'
  };
  const C = {
    name: 'fldtsbmrCSmGqC4Hb', key: 'fld2Fcn3KYiZ0R27B',
    absence: 'fld6TmPyz5al6IbPf', teacher: 'fldp7tNexDn8rkZfu',
    email: 'fldL1PtYw5CCcK7WH', classNum: 'fldLUacaxlz2SJQwC',
    date: 'fld6cMZZ9VJfMPqJB', hours: 'fldNZ5dy8hFX05C25',
    link: 'fldNu6pqmnKeXh4ty'
  };
  const H = {
    key: 'fldfMRaqWZFEMv36M', classNum: 'fldd6JfbXm1gYJF4f',
    date: 'fld1AFy3hw88o9wqN', name: 'fldXcijGPH04eNHrD',
    email: 'fldb1c0Hdm3lSrcxb', status: 'fldxjugPzel0mwARs',
    checked: 'fldBGRzkvTan14aPW', resolved: 'fldqLE6Jp3weuAj4F'
  };
  const ABS_REPLACEMENT = 'fldpe4Y3zKJQCrMrK';
  const REFRESH_MS = 5 * 60 * 1000;
  const parisClock = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  });
  let generation = 0;
  let model = emptyModel();
  let pending = null;
  let interval = null;
  let listening = false;
  let opener = null;
  let selectedKey = null;
  let teacherCache = null;
  let actionMessage = '';
  let courseUIInstalled = false;
  let attendanceUIInstalled = false;
  const applying = new Set();
  const locallySaved = new Set();
  const locallySavedCourses = new Set();

  function emptyModel() {
    return {
      teacherId: null, items: [], offers: new Map(), openIds: new Set(),
      applications: new Set(), reports: [], classInfo: new Map(),
      courseSignature: '', pendingCourseIds: new Set(), refreshed: 0, error: '', loaded: false
    };
  }
  function textValue(value) {
    if (Array.isArray(value)) return value.map(textValue).join(', ');
    if (value && typeof value === 'object') return String(value.name || value.value || '');
    return String(value == null ? '' : value);
  }
  function norm(value) { return textValue(value).trim().toLowerCase(); }
  function html(value) {
    return textValue(value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function formulaString(value) { return '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"'; }
  function query(fields, formula, view, fieldIds = true) {
    const p = new URLSearchParams({ returnFieldsByFieldId: String(fieldIds) });
    for (const field of fields) p.append('fields[]', field);
    if (formula) p.set('filterByFormula', formula);
    if (view) p.set('view', view);
    return '?' + p.toString();
  }
  function parisParts(now) {
    return Object.fromEntries(parisClock.formatToParts(now || new Date()).filter(function (p) {
      return p.type !== 'literal';
    }).map(function (p) { return [p.type, p.value]; }));
  }
  function parisDate(now) {
    const p = parisParts(now);
    return p.year + '-' + p.month + '-' + p.day;
  }
  function addDays(date, days) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return '';
    const d = new Date(date + 'T12:00:00Z');
    if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== date) return '';
    d.setUTCDate(d.getUTCDate() + days);
    return d.toISOString().slice(0, 10);
  }
  function scheduledAttendanceDays(jour) {
    const words = textValue(jour).normalize('NFD').replace(/\p{M}/gu, '')
      .toLowerCase().split(/[^\p{L}]+/u);
    const aliases = [
      ['dimanche', 'sunday', 'ראשון'], ['lundi', 'monday', 'שני'],
      ['mardi', 'tuesday', 'שלישי'], ['mercredi', 'wednesday', 'רביעי'],
      ['jeudi', 'thursday', 'חמישי'], ['vendredi', 'friday', 'שישי', 'ששי'],
      ['samedi', 'saturday', 'שבת']
    ];
    return aliases.map(function (names, day) {
      return names.some(function (name) { return words.includes(name); }) ? day : -1;
    }).filter(function (day) { return day >= 0; });
  }
  function attendanceStartMinutes(horaires) {
    const match = textValue(horaires).match(/^\s*(\d{1,2})(?:\s*[:.]\s*(\d{2})|\s*h(?:\s*(\d{2}))?)?(?=\s*(?:[-–—à]|$))/i);
    if (!match) return 1440;
    const hour = Number(match[1]), minute = Number(match[2] || match[3] || 0);
    return hour < 24 && minute < 60 ? hour * 60 + minute : 1440;
  }
  function compareAttendanceClasses(a, b) {
    // Du lundi au dimanche ; retenir le premier jour pour les classes à plusieurs séances.
    const firstDay = function (cls) {
      return Math.min(7, ...scheduledAttendanceDays(cls.jour).map(function (day) { return (day + 6) % 7; }));
    };
    const dayA = firstDay(a), dayB = firstDay(b);
    if (dayA !== dayB) return dayA - dayB;
    if (dayA === 7) return 0;
    return attendanceStartMinutes(a.horaires) - attendanceStartMinutes(b.horaires);
  }
  function suggestedAttendanceDate(jour, today) {
    if (!addDays(today, 0)) return '';
    const days = scheduledAttendanceDays(jour);
    if (!days.length) return today;
    const weekday = new Date(today + 'T12:00:00Z').getUTCDay();
    const daysAgo = Math.min.apply(null, days.map(function (day) { return (weekday - day + 7) % 7; }));
    return addDays(today, -daysAgo);
  }
  function dueInstant(date) {
    const due = addDays(date, 2);
    if (!due) return '';
    const guess = new Date(due + 'T09:00:00Z');
    const p = parisParts(guess);
    const localAsUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    return new Date(guess.getTime() * 2 - localAsUTC).toISOString();
  }
  function reportDue(fields, now) {
    const due = addDays(textValue(fields[H.date]), 2);
    if (!due || textValue(fields[H.status]) !== 'Manquante' || fields[H.resolved]) return false;
    // Le rapport doit avoir effectivement contrôlé la séance à J+2 ou après.
    if (textValue(fields[H.checked]).slice(0, 10) < due) return false;
    const p = parisParts(now);
    const today = p.year + '-' + p.month + '-' + p.day;
    return today > due || (today === due && +p.hour >= 9);
  }
  function responsibleTeacher(report, teachers, absences, classInfo) {
    const f = report.fields;
    const replacements = new Set();
    for (const absence of absences) {
      const a = absence.fields;
      const sameClass = (a[FLD_ABS_CLASSE] || []).some(function (id) {
        return String((classInfo.get(id) || {}).num) === textValue(f[H.classNum]).trim();
      });
      if (sameClass && textValue(a[FLD_ABS_DATE]).slice(0, 10) === f[H.date]) {
        for (const id of a[ABS_REPLACEMENT] || []) replacements.add(id);
      }
    }
    if (replacements.size) return replacements.size === 1 ? Array.from(replacements)[0] : null;
    const email = norm(f[H.email]);
    const matches = teachers.filter(function (teacher) {
      return email ? norm(teacher.fields.Email) === email : norm(teacher.fields.Name) === norm(f[H.name]);
    });
    // Les noms ambigus ne donnent jamais lieu à un rappel au mauvais compte.
    return matches.length === 1 ? matches[0].id : null;
  }
  function fromRecord(record) {
    const f = record.fields;
    let data = {};
    try { data = JSON.parse(f[N.data] || '{}'); } catch (_) { /* ancien enregistrement illisible */ }
    return {
      id: record.id, key: f[N.key], type: f[N.type], source: f[N.source],
      title: f[N.title] || '', detail: f[N.detail] || '', data: data,
      date: f[N.date] || record.createdTime || '', readAt: f[N.read] || '',
      closedAt: f[N.closed] || '', status: ''
    };
  }
  function unread(item) { return !item.readAt && !item.closedAt; }
  function current(capture) {
    return capture.generation === generation && state.teacher && state.teacher.id === capture.teacher.id;
  }
  function captureSession() {
    return { generation: generation, teacher: Object.assign({}, state.teacher) };
  }
  function headerHtml() {
    return '<button type="button" class="notifications-bell" id="notifications-bell" ' +
      'aria-label="עדכונים" aria-haspopup="dialog" aria-expanded="false" onclick="LaviNotifications.toggle()">' +
      '<svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" stroke-width="1.8" ' +
      'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/>' +
      '<path d="M10 21h4"/></svg><span id="notifications-dot" class="notifications-dot" hidden></span></button>';
  }
  function updateBell() {
    const button = document.getElementById('notifications-bell');
    const dot = document.getElementById('notifications-dot');
    const hasUnread = model.items.some(unread);
    if (dot) dot.hidden = !hasUnread;
    if (button) button.setAttribute('aria-label', hasUnread ? 'עדכונים — יש עדכונים שלא נקראו' : 'עדכונים');
  }
  function completedClasses() {
    return state.classes.filter(function (cls) { return cls.status === 'Complete'; });
  }
  function withCompletedClasses(render, context, args) {
    const allClasses = state.classes;
    state.classes = completedClasses();
    try { return render.apply(context, args); }
    finally { state.classes = allClasses; }
  }
  function courseReportIsSent(_cls, records) {
    // Même règle que le formulaire existant pour les bilans déjà enregistrés.
    return records.length > 0;
  }
  function updateCourseReportBadge() {
    function dotHtml(id) {
      return '<span id="' + id + '" class="course-report-dot" role="img" aria-label="יש דוחות סיום קורס למילוי" hidden></span>';
    }
    const bar = document.getElementById('tabs-bar');
    if (bar && !document.getElementById('sikkum-tab-dot')) {
      const next = bar.innerHTML.replace(/(<button\b[^>]*\bdata-tab="sikkum"[^>]*>[\s\S]*?)(<\/button>)/,
        '$1' + dotHtml('sikkum-tab-dot') + '$2');
      if (next !== bar.innerHTML) bar.innerHTML = next;
    }
    const root = document.getElementById('root');
    if (root && !document.getElementById('sikkum-home-dot')) {
      const next = root.innerHTML.replace(/(<div class="welcome-card" onclick="openTab\('sikkum'\)">[\s\S]*?<div class="welcome-card-title">[\s\S]*?)(<\/div>)/,
        '$1' + dotHtml('sikkum-home-dot') + '$2');
      if (next !== root.innerHTML) root.innerHTML = next;
    }
    for (const id of ['sikkum-tab-dot', 'sikkum-home-dot']) {
      const dot = document.getElementById(id);
      if (dot) dot.hidden = model.pendingCourseIds.size === 0;
    }
  }
  function pendingFromLoadedClasses() {
    model.pendingCourseIds = new Set(completedClasses().filter(function (cls) {
      return sentClasses[cls.id] !== 'sent' && !locallySavedCourses.has(cls.id);
    }).map(function (cls) { return cls.id; }));
    updateCourseReportBadge();
  }
  function invalidateCourseReportClasses() {
    // Recharger au prochain accès au bilan ; ne pas remplacer un formulaire en cours.
    classesPromise = null;
    classesLoaded = false;
  }
  function installCourseReportUI() {
    if (courseUIInstalled) return;
    courseUIInstalled = true;
    // Le module est chargé avant le script principal. Ces adaptations sont donc
    // installées au démarrage du compte, une fois les fonctions de l'app disponibles.
    // L'affichage du bilan est filtré sans modifier les classes utilisées par נוכחות.
    const originalBuild = buildSikkumHtml;
    buildSikkumHtml = function () {
      const result = withCompletedClasses(originalBuild, this, arguments);
      return result + (completedClasses().length ? '' :
        '<div class="notification-empty">אין כרגע כיתות שהסתיימו. דוח סיום קורס יופיע כאן לאחר סיום הכיתה.</div>');
    };
    const originalRender = renderSikkumTab;
    renderSikkumTab = function () {
      const panel = document.getElementById('tab-sikkum');
      const drafts = panel ? Array.from(panel.querySelectorAll('input:enabled, textarea:enabled, select:enabled'))
        .map(function (input) { return { id: input.id, value: input.value }; }) : [];
      const result = withCompletedClasses(originalRender, this, arguments);
      for (const draft of drafts) {
        const input = document.getElementById(draft.id);
        if (input && !input.disabled) input.value = draft.value;
      }
      updateCourseReportBadge();
      return result;
    };
    const originalTabs = renderTabsBar;
    renderTabsBar = function () {
      const result = originalTabs.apply(this, arguments);
      updateCourseReportBadge();
      return result;
    };
    const originalWelcome = renderWelcome;
    renderWelcome = function () {
      const result = originalWelcome.apply(this, arguments);
      updateCourseReportBadge();
      return result;
    };
    const originalFetch = fetchClassesData;
    fetchClassesData = async function () {
      const capture = captureSession();
      const loaded = await originalFetch.apply(this, arguments);
      if (!loaded || !current(capture)) return loaded;
      const classes = state.classes;
      const hours = new Map();
      // Le chargement principal ne conserve pas les horaires : lire seulement ce champ.
      try {
        for (let i = 0; i < classes.length; i += 20) {
          if (!current(capture)) return false;
          const formula = 'OR(' + classes.slice(i, i + 20).map(function (cls) {
            return 'RECORD_ID()=' + formulaString(cls.id);
          }).join(',') + ')';
          const records = await getAll(BASE_COURS, TABLE_CLASSES, query([FLD_CL_HORAIRES], formula));
          for (const record of records) hours.set(record.id, record.fields[FLD_CL_HORAIRES] || '');
        }
      } catch (_) {
        // Les présences restent accessibles si cette seule lecture complémentaire échoue.
        console.warn('Tri des classes : horaires indisponibles');
      }
      if (!current(capture) || state.classes !== classes) return false;
      for (const cls of classes) cls.horaires = hours.get(cls.id) || '';
      pendingFromLoadedClasses();
      return loaded;
    };
    const originalSubmit = submitClass;
    submitClass = async function (classId) {
      const cls = completedClasses().find(function (c) { return c.id === classId; });
      if (!cls || !cls.studentIds.length) return;
      const capture = captureSession();
      const result = await originalSubmit.apply(this, arguments);
      if (current(capture) && sentClasses[classId] === 'sent') {
        await courseReportSaved(classId);
        const next = completedClasses().find(function (c) { return sentClasses[c.id] !== 'sent'; });
        const target = document.getElementById(next ? 'block-' + next.id : 'tab-sikkum');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
      return result;
    };
    if (!document.getElementById('course-report-style')) {
      const style = document.createElement('style');
      style.id = 'course-report-style';
      style.textContent = '.course-report-dot{display:inline-block;width:8px;height:8px;margin-inline-start:7px;border-radius:50%;background:#ed4540;vertical-align:middle}.course-report-dot[hidden]{display:none}';
      (document.head || document.body).appendChild(style);
    }
  }
  function installAttendanceDateUI() {
    if (attendanceUIInstalled) return;
    attendanceUIInstalled = true;
    const originalBuild = buildPresenceHtml;
    buildPresenceHtml = function () {
      const sourceClasses = state.classes;
      state.classes = sourceClasses.slice().sort(compareAttendanceClasses);
      try { return originalBuild.apply(this, arguments); }
      finally { state.classes = sourceClasses; }
    };
    // Charger la séance proposée avant de permettre la saisie : les présences
    // préchargées par l'app correspondent au jour courant, pas forcément au cours.
    loadAndRenderPresenceChecklist = async function (classId, dateStr) {
      const cls = state.classes.find(function (c) { return c.id === classId; });
      const input = document.getElementById('pres-date-' + classId);
      if (!cls || !input || input.value !== dateStr || !state.teacher) return;
      const capture = captureSession();
      const loadedVersion = presenceSaveVersion;
      const cache = { dateStr: dateStr, existingMap: {}, loading: true };
      state.presenceCache[classId] = cache;
      const list = document.getElementById('pres-list-' + classId);
      const chapter = document.getElementById('pres-chapitre-' + classId);
      const lesson = document.getElementById('pres-lecon-' + classId);
      const status = document.getElementById('pres-save-status-' + classId);
      const saveButton = document.getElementById('pres-btn-' + classId);
      const errorBox = document.getElementById('pres-error-' + classId);
      const badge = document.getElementById('pres-status-' + classId);
      const block = document.getElementById('presblock-' + classId);
      function selected() {
        return current(capture) && document.getElementById(input.id) === input &&
          input.value === dateStr && state.presenceCache[classId] === cache;
      }
      updatePresenceDateWarning(classId);
      if (status) { status.textContent = 'טוען נוכחות…'; status.dataset.status = 'loading'; }
      if (saveButton) { saveButton.disabled = true; saveButton.textContent = 'שמור'; }
      for (const field of [chapter, lesson]) {
        if (field) { field.value = ''; field.disabled = true; }
      }
      if (list) list.innerHTML = '<div class="loading" style="padding:1rem;"><div class="spinner"></div></div>';
      if (errorBox) errorBox.innerHTML = '';
      if (badge) badge.style.display = 'none';
      if (block) block.classList.remove('sent');
      try {
        if (!addDays(dateStr, 0)) throw new Error('Invalid date');
        const formula = 'AND({Classes}=' + formulaString(cls.num) +
          ',IS_SAME({Date},' + formulaString(dateStr) + ",'day'))";
        const records = await getAll(BASE_COURS, TABLE_PRESENCES_JOUR,
          query([], formula));
        // Une réponse lente ne doit écraser ni une nouvelle date ni un autre compte.
        if (!selected()) return;
        for (const record of records) {
          const fields = record.fields;
          const sid = (fields[FLD_PRES_ELEVE] || [])[0];
          if (sid) cache.existingMap[sid] = { recordId: record.id,
            present: !!fields[FLD_PRES_PRESENT], motif: fields[FLD_PRES_MOTIF] || '' };
        }
        const fields = records.length ? records[0].fields : {};
        const meta = { chapitre: fields[FLD_PRES_CHAPITRE] == null ? '' : fields[FLD_PRES_CHAPITRE],
          lecon: fields[FLD_PRES_LECON] || '' };
        state.presenceMeta[classId] = meta;
        if (chapter) { chapter.value = String(meta.chapitre); chapter.classList.remove('missing'); }
        if (lesson) lesson.value = meta.lecon;
        if (list) list.innerHTML = buildStudentChecklist(cls, cache.existingMap);
        if (badge) {
          badge.style.display = records.length ? 'inline-block' : 'none';
          badge.textContent = dateStr === getTodayStr() ? '✓ נרשם היום' : '✓ נרשם לתאריך זה';
        }
        if (block && records.length) block.classList.add('sent');
        cache.loading = false;
        cache.loaded = true;
        for (const field of [chapter, lesson]) { if (field) field.disabled = false; }
        if (saveButton) saveButton.disabled = false;
        if (status) { status.textContent = 'בסיום מילוי הנוכחות יש ללחוץ על שמור'; status.dataset.status = 'ready'; }
        restorePresenceDraft(cls, dateStr, false, loadedVersion);
        renderPresenceHistory(classId);
      } catch (_) {
        if (!selected()) return;
        cache.loading = false;
        cache.loaded = false;
        for (const field of [chapter, lesson]) { if (field) field.disabled = true; }
        if (saveButton) saveButton.disabled = true;
        if (status) { status.textContent = 'השמירה ממתינה לטעינת הנוכחות'; status.dataset.status = 'error'; }
        if (list) list.innerHTML = '';
        if (errorBox) errorBox.innerHTML = '<div class="error-msg">לא ניתן לטעון את הנוכחות לתאריך זה. ' +
          '<button type="button" class="btn-ghost" onclick="onPresenceDateChange(\'' + html(classId) + '\')">ניסיון נוסף</button></div>';
      }
    };
    const originalRender = renderPresenceTab;
    renderPresenceTab = function () {
      const result = originalRender.apply(this, arguments);
      const today = getTodayStr();
      const loads = state.classes.filter(function (cls) { return cls.status !== 'Complete'; }).map(function (cls) {
        const input = document.getElementById('pres-date-' + cls.id);
        if (!input) return;
        input.value = presenceDraftDate(cls.id, suggestedAttendanceDate(cls.jour, today));
        return loadAndRenderPresenceChecklist(cls.id, input.value);
      });
      return Promise.all(loads).then(function () { return result; });
    };
    const originalReplacement = renderRemplacementConfirm;
    renderRemplacementConfirm = function () {
      const result = originalReplacement.apply(this, arguments);
      const input = document.getElementById('remp-date');
      if (input && remplacementSelected) {
        input.value = suggestedAttendanceDate(remplacementSelected.jour, getTodayStr());
        updatePresenceDateWarning();
      }
      return result;
    };
  }
  function start() {
    installCourseReportUI();
    installAttendanceDateUI();
    if (!listening) {
      listening = true;
      window.addEventListener('focus', function () {
        if (state.teacher) refresh().catch(function () {});
      });
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && state.teacher) refresh().catch(function () {});
      });
    }
    if (!interval) interval = setInterval(function () {
      if (!document.hidden && state.teacher) refresh().catch(function () {});
    }, REFRESH_MS);
    updateBell();
    updateCourseReportBadge();
  }
  function reset() {
    generation++;
    if (interval) clearInterval(interval);
    interval = null;
    pending = null;
    model = emptyModel();
    teacherCache = null;
    actionMessage = '';
    selectedKey = null;
    applying.clear();
    locallySaved.clear();
    locallySavedCourses.clear();
    updateCourseReportBadge();
    const d = document.getElementById('notifications-dialog');
    if (d && d.open) d.close();
    if (d) d.remove();
  }
  async function upsert(table, keyField, records, capture) {
    const saved = [];
    for (let i = 0; i < records.length; i += 10) {
      if (!current(capture)) return saved;
      const result = await api(BASE_COURS, table, '', 'PATCH', {
        performUpsert: { fieldsToMergeOn: [keyField] },
        records: records.slice(i, i + 10), returnFieldsByFieldId: true
      });
      saved.push.apply(saved, result.records || []);
    }
    return saved;
  }
  async function refresh(force) {
    if (!state.teacher) return;
    if (pending) return pending;
    if (!force && model.loaded && Date.now() - model.refreshed < REFRESH_MS) {
      updateBell();
      renderProposals();
      return;
    }
    const capture = captureSession();
    const task = load(capture).catch(function (error) {
      if (current(capture)) {
        model.error = 'לא ניתן לטעון את העדכונים כרגע. אפשר לנסות שוב.';
        renderDialog();
        renderProposals();
      }
      // Ne pas afficher les réponses Airtable qui peuvent contenir des données privées.
      console.warn('Notifications: actualisation impossible', error && error.name || 'Erreur');
    });
    pending = task;
    try { await task; } finally { if (pending === task) pending = null; }
  }
  async function load(capture) {
    const teacher = capture.teacher;
    const absFields = [FLD_ABS_DATE, FLD_ABS_CLASSE, FLD_ABS_TEACHER, ABS_REPLACEMENT];
    const prefix = teacher.id + '|';
    const results = await Promise.all([
      getAll(BASE_COURS, TABLE_NOTIFICATIONS, query(Object.values(N),
        'LEFT({' + N.key + '},' + prefix.length + ')=' + formulaString(prefix))),
      getAll(BASE_COURS, TABLE_ABSENCES, query(absFields, '', VIEW_REMPLACEMENT)),
      getAll(BASE_COURS, TABLE_HISTORY, query(Object.values(H))),
      getAll(BASE_COURS, TABLE_CANDIDATURES, query(Object.values(C),
        '{' + C.email + '}=' + formulaString(norm(teacher.email)))),
      getAll(BASE_COURS, TABLE_ABSENCES, query(absFields)),
      teacherCache ? Promise.resolve(teacherCache) :
        getAll(BASE_COURS, TABLE_TEACHERS, '?fields%5B%5D=Name&fields%5B%5D=Email'),
      getAll(BASE_COURS, TABLE_RAPPORTS,
        query(['fld5pPY7sfAzWNFJB', 'fldv20CiFCcpI5D0a'], '{Prof}=' + formulaString(teacher.name))),
      api(BASE_COURS, TABLE_TEACHERS, '/' + teacher.id)
    ]);
    if (!current(capture)) return;
    const [stored, visible, reports, applications, absences, teachers, courseReports, profile] = results;
    teacher.classIds = Array.from(new Set(profile.fields['Classes 5786'] || []));
    const classLinksChanged = JSON.stringify(teacher.classIds) !== JSON.stringify(state.teacher.classIds);
    if (classLinksChanged) {
      // Une nouvelle référence invalide aussi un ancien préchargement en cours.
      state.teacher = Object.assign({}, state.teacher, { classIds: teacher.classIds });
      invalidateCourseReportClasses();
    }
    teacherCache = teachers;
    const classIds = Array.from(new Set((teacher.classIds || []).concat(absences.concat(visible).flatMap(function (r) {
      return r.fields[FLD_ABS_CLASSE] || [];
    }))));
    const info = new Map();
    const courseClasses = new Map();
    const lieux = await loadLieuxMap();
    for (let i = 0; i < classIds.length; i += 20) {
      if (!current(capture)) return;
      const formula = 'OR(' + classIds.slice(i, i + 20).map(function (id) {
        return 'RECORD_ID()=' + formulaString(id);
      }).join(',') + ')';
      const records = await getAll(BASE_COURS, TABLE_CLASSES, query([
        FLD_CL_NUM, FLD_CL_CHAPITRE, FLD_CL_JOUR_TEXT, FLD_CL_HORAIRES, FLD_CL_ENDROIT,
        FLD_CL_STATUS, FLD_CL_STUDENTS
      ], formula));
      for (const r of records) {
        const f = r.fields;
        info.set(r.id, {
          classId: r.id, num: textValue(f[FLD_CL_NUM]), chapitre: textValue(f[FLD_CL_CHAPITRE]),
          jour: textValue(f[FLD_CL_JOUR_TEXT]), horaires: textValue(f[FLD_CL_HORAIRES]),
          endroit: (f[FLD_CL_ENDROIT] || []).map(function (id) { return lieux[id] || ''; }).filter(Boolean).join(', ')
        });
        courseClasses.set(r.id, {
          classId: r.id, num: textValue(f[FLD_CL_NUM]),
          status: textValue(f[FLD_CL_STATUS]), studentIds: f[FLD_CL_STUDENTS] || []
        });
      }
    }
    if (!current(capture)) return;
    const ownClasses = (teacher.classIds || []).map(function (id) { return courseClasses.get(id); }).filter(Boolean);
    const sentCourseIds = new Set(ownClasses.filter(function (cls) {
      return locallySavedCourses.has(cls.classId) || courseReportIsSent(cls, courseReports.filter(function (r) {
        return textValue(r.fields.fld5pPY7sfAzWNFJB).trim() === cls.num.trim();
      }));
    }).map(function (cls) { return cls.classId; }));
    const pendingCourses = ownClasses.filter(function (cls) {
      return cls.status === 'Complete' && !sentCourseIds.has(cls.classId);
    });
    const courseSignature = JSON.stringify(ownClasses.map(function (cls) {
      return [cls.classId, cls.num, cls.status, cls.studentIds, sentCourseIds.has(cls.classId)];
    }));
    const now = new Date();
    const today = parisDate(now);
    const openIds = new Set(visible.filter(function (r) {
      return r.fields[FLD_ABS_DATE] >= today && !(r.fields[ABS_REPLACEMENT] || []).length;
    }).map(function (r) { return r.id; }));
    const offers = new Map(absences.concat(visible).map(function (r) {
      const f = r.fields;
      const classId = (f[FLD_ABS_CLASSE] || [])[0];
      return [r.id, Object.assign({}, info.get(classId) || {}, {
        id: r.id, classId: classId, date: f[FLD_ABS_DATE] || '',
        assigned: (f[ABS_REPLACEMENT] || []).length > 0,
        teacherIds: f[FLD_ABS_TEACHER] || [], createdTime: r.createdTime
      })];
    }));
    const items = new Map();
    for (const r of stored) {
      if (!(r.fields[N.teacher] || []).includes(teacher.id)) continue;
      const item = fromRecord(r);
      // Lecture monotone même si deux onglets ont chargé avant le clic.
      const local = model.items.find(function (n) { return n.key === item.key; });
      if (local) {
        item.readAt = item.readAt || local.readAt;
        item.closedAt = item.closedAt || local.closedAt;
      }
      const prior = items.get(item.key);
      if (prior) {
        prior.readAt = prior.readAt || item.readAt;
        prior.closedAt = prior.closedAt || item.closedAt;
      } else items.set(item.key, item);
    }
    const toCreate = [];
    function addItem(item) {
      if (items.has(item.key)) return;
      items.set(item.key, item);
      toCreate.push({ fields: {
        [N.key]: item.key, [N.teacher]: [teacher.id], [N.type]: item.type,
        [N.source]: item.source, [N.title]: item.title, [N.detail]: item.detail,
        [N.data]: JSON.stringify(item.data), [N.date]: item.date
      } });
    }
    for (const id of openIds) {
      const offer = offers.get(id);
      if (!offer || !offer.num) continue;
      addItem({
        key: prefix + 'remplacement|' + id, type: 'remplacement', source: id,
        title: 'אפשרות חדשה להחלפה — כיתה ' + offer.num,
        detail: offerDetail(offer), data: offer,
        date: offer.createdTime || now.toISOString(), readAt: '', closedAt: ''
      });
    }
    for (const report of reports) {
      const f = report.fields;
      if (!reportDue(f, now) || responsibleTeacher(report, teachers, absences, info) !== teacher.id) continue;
      const source = textValue(f[H.classNum]).trim() + '_' + f[H.date];
      if (locallySaved.has(source)) continue;
      addItem({
        key: prefix + 'presence|' + source, type: 'presence', source: source,
        title: 'תזכורת למילוי נוכחות — כיתה ' + textValue(f[H.classNum]),
        detail: 'טרם הושלמה נוכחות לשיעור בתאריך ' + formatFrDate(f[H.date]),
        data: { classNum: textValue(f[H.classNum]).trim(), date: f[H.date], reportId: report.id },
        date: dueInstant(f[H.date]), readAt: '', closedAt: ''
      });
    }
    for (const cls of pendingCourses) {
      addItem({
        key: prefix + 'sikkum|' + cls.classId, type: 'sikkum', source: cls.classId,
        title: 'כיתה ' + cls.num + ' הסתיימה — יש למלא דוח סיום קורס',
        detail: 'דוח סיום הקורס ממתין למילוי עבור כיתה ' + cls.num,
        data: { classId: cls.classId, classNum: cls.num },
        date: now.toISOString(), readAt: '', closedAt: ''
      });
    }
    const created = await upsert(TABLE_NOTIFICATIONS, N.key, toCreate, capture);
    if (!current(capture)) return;
    for (const r of created) items.set(r.fields[N.key], fromRecord(r));
    const toClose = [];
    for (const item of items.values()) {
      let closed = false;
      if (item.type === 'remplacement') {
        const offer = offers.get(item.source);
        if (offer) item.data = offer;
        item.detail = offerDetail(item.data);
        item.status = offer && offer.assigned ? 'השיעור כבר אויש' :
          !openIds.has(item.source) ? 'ההצעה אינה זמינה עוד' : '';
        closed = !openIds.has(item.source);
      } else if (item.type === 'sikkum') {
        const cls = ownClasses.find(function (c) { return c.classId === item.source; });
        if (sentCourseIds.has(item.source) || locallySavedCourses.has(item.source)) item.status = 'דוח סיום הקורס נשלח';
        else if (!cls || cls.status !== 'Complete') item.status = 'התזכורת אינה פעילה עוד';
        closed = !!item.status;
      } else if (item.type === 'presence') {
        if (locallySaved.has(item.source)) item.status = 'הנוכחות הושלמה';
        const report = reports.find(function (r) {
          return textValue(r.fields[H.classNum]).trim() + '_' + r.fields[H.date] === item.source;
        });
        if (item.status) { /* sauvegarde de cette séance dans l'application */ }
        else if (report) {
          const status = textValue(report.fields[H.status]);
          if (status === 'Saisie' || report.fields[H.resolved]) item.status = 'הנוכחות הושלמה';
          else if (status !== 'Manquante' || responsibleTeacher(report, teachers, absences, info) !== teacher.id) {
            item.status = 'התזכורת אינה פעילה עוד';
          }
        } else item.status = 'התזכורת אינה פעילה עוד';
        closed = !!item.status;
      }
      if (closed && !item.closedAt && item.id) {
        item.closedAt = now.toISOString();
        toClose.push({ id: item.id, fields: { [N.closed]: item.closedAt } });
      }
      if (item.closedAt && !item.status) item.status = item.type === 'remplacement' ?
        'ההצעה אינה זמינה עוד' : 'התזכורת נסגרה';
    }
    for (let i = 0; i < toClose.length; i += 10) {
      if (!current(capture)) return;
      await api(BASE_COURS, TABLE_NOTIFICATIONS, '', 'PATCH', { records: toClose.slice(i, i + 10) });
    }
    if (!current(capture)) return;
    for (const item of items.values()) {
      const local = model.items.find(function (n) { return n.key === item.key; });
      if (local) {
        item.readAt = item.readAt || local.readAt;
        item.closedAt = item.closedAt || local.closedAt;
        item.status = item.status || local.status;
      }
    }
    const coursesChanged = classLinksChanged || (model.courseSignature && model.courseSignature !== courseSignature);
    model = {
      teacherId: teacher.id, items: Array.from(items.values()).sort(function (a, b) {
        return b.date.localeCompare(a.date);
      }),
      offers: offers, openIds: openIds,
      applications: new Set(applications.flatMap(function (r) {
        return (r.fields[C.teacher] || []).includes(teacher.id) ? r.fields[C.absence] || [] : [];
      })),
      reports: reports, classInfo: info, courseSignature: courseSignature,
      pendingCourseIds: new Set(pendingCourses.filter(function (cls) {
        return !locallySavedCourses.has(cls.classId);
      }).map(function (cls) { return cls.classId; })),
      refreshed: Date.now(), error: '', loaded: true
    };
    updateCourseReportBadge();
    if (coursesChanged) invalidateCourseReportClasses();
    updateBell();
    renderDialog();
    renderProposals();
  }
  function offerDetail(offer) {
    return [formatFrDate(offer.date), offer.jour, offer.horaires, offer.endroit,
      offer.chapitre ? 'פרק נוכחי: ' + offer.chapitre : ''].filter(Boolean).join(' · ');
  }
  function offerButton(offer) {
    let label = 'אני פנוי/ה להחלפה', disabled = false;
    if (!model.openIds.has(offer.id) || offer.assigned) { label = 'השיעור כבר אויש'; disabled = true; }
    else if (model.applications.has(offer.id)) { label = 'המועמדות נשלחה ✓'; disabled = true; }
    else if (applying.has(offer.id)) { label = 'שומר…'; disabled = true; }
    else if (model.error) { label = 'יש לרענן לפני שליחת מועמדות'; disabled = true; }
    else if ((offer.teacherIds || []).includes(state.teacher.id)) { label = 'היעדרות שלך'; disabled = true; }
    return '<button type="button" class="notification-apply" data-apply-offer="' + html(offer.id) +
      '" onclick="LaviNotifications.apply(this.dataset.applyOffer)"' + (disabled ? ' disabled' : '') +
      '>' + label + '</button>';
  }
  function renderProposals() {
    const container = document.getElementById('remplacement-proposals');
    if (!container || !state.teacher) return;
    if (!model.loaded) {
      container.innerHTML = model.error ? '<div class="notification-error">' + html(model.error) +
        ' <button class="btn-ghost" onclick="LaviNotifications.refresh(true)">ניסיון נוסף</button></div>' :
        '<div class="loading" style="padding:1rem;">טוען הצעות להחלפה…</div>';
      return;
    }
    const offers = Array.from(model.offers.values()).filter(function (o) {
      return model.openIds.has(o.id) && o.num;
    }).sort(function (a, b) { return a.date.localeCompare(b.date); });
    container.innerHTML = (model.error || actionMessage ? '<div class="notification-error" role="status">' +
      html(model.error || actionMessage) + '</div>' : '') +
      (offers.length ? '<div class="remplacement-props"><div class="remplacement-props-title">🔄 הצעות להחלפת שיעורים</div>' +
        '<div class="remplacement-props-list">' + offers.map(function (offer) {
          return '<div class="remplacement-prop-card"><div class="remplacement-prop-head"><span>כיתה ' +
            html(offer.num) + '</span><span class="remplacement-prop-date">' + html(formatFrDate(offer.date)) +
            '</span></div><div class="remplacement-prop-body">' + html(offerDetail(offer)) +
            '</div>' + offerButton(offer) + '</div>';
        }).join('') + '</div></div>' : '');
  }
  function ensureDialog() {
    let dialog = document.getElementById('notifications-dialog');
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'notifications-dialog';
    dialog.className = 'notifications-dialog';
    dialog.setAttribute('aria-labelledby', 'notifications-title');
    dialog.setAttribute('dir', 'rtl');
    dialog.innerHTML = '<div class="notifications-heading"><h2 id="notifications-title">עדכונים</h2>' +
      '<button type="button" class="notification-close" aria-label="סגירה" onclick="LaviNotifications.close()">×</button></div>' +
      '<div id="notifications-content"></div><div id="notifications-message" class="notification-error" role="status"></div>';
    dialog.addEventListener('click', function (e) {
      if (e.target === dialog) { close(); return; }
      const button = e.target.closest('[data-notification-key]');
      if (button) openItem(button.dataset.notificationKey);
    });
    dialog.addEventListener('close', function () {
      const bell = document.getElementById('notifications-bell');
      if (bell) bell.setAttribute('aria-expanded', 'false');
      if (opener && opener.isConnected) opener.focus();
    });
    document.body.appendChild(dialog);
    return dialog;
  }
  async function toggle() {
    const dialog = ensureDialog();
    if (dialog.open) { close(); return; }
    opener = document.activeElement;
    selectedKey = null;
    renderDialog();
    dialog.showModal();
    document.getElementById('notifications-bell').setAttribute('aria-expanded', 'true');
    await refresh(true);
  }
  function close() {
    const dialog = document.getElementById('notifications-dialog');
    if (dialog && dialog.open) dialog.close();
  }
  function renderDialog() {
    const container = document.getElementById('notifications-content');
    if (!container) return;
    if (selectedKey) {
      const item = model.items.find(function (n) { return n.key === selectedKey; });
      if (item) {
        container.innerHTML = '<button type="button" class="btn-ghost notification-back" onclick="LaviNotifications.back()">← לכל העדכונים</button>' +
          '<div class="notification-detail"><h3>' + html(item.title) + '</h3><p>' + html(item.detail) + '</p>' +
          (item.status ? '<span class="notification-status">' + html(item.status) + '</span>' : '') +
          (item.type === 'remplacement' && item.data.id ? offerButton(item.data) : '') + '</div>';
        showMessage(model.error || actionMessage);
        return;
      }
    }
    container.innerHTML = !model.loaded && !model.error ? '<div class="loading">טוען עדכונים…</div>' :
      model.items.length ? '<div class="notifications-list">' + model.items.map(function (item) {
        return '<button type="button" class="notification-item' + (unread(item) ? ' is-unread' : '') +
          '" data-notification-key="' + html(item.key) + '"><span class="notification-item-title">' +
          (unread(item) ? '<span class="notification-unread" aria-label="לא נקראה"></span>' : '') +
          html(item.title) + '</span><span class="notification-item-detail">' + html(item.detail) +
          '</span>' + (item.status ? '<span class="notification-status">' + html(item.status) + '</span>' : '') +
          '</button>';
      }).join('') + '</div>' : '<div class="notification-empty">אין עדכונים כרגע</div>';
    showMessage(model.error || actionMessage);
  }
  function back() { selectedKey = null; renderDialog(); }
  function showMessage(message) {
    const element = document.getElementById('notifications-message');
    if (element) element.textContent = message || '';
  }
  async function openItem(key) {
    const capture = captureSession();
    const item = model.items.find(function (n) { return n.key === key; });
    if (!item || !item.id) return;
    selectedKey = key;
    try {
      if (!item.readAt) {
        const readAt = new Date().toISOString();
        await api(BASE_COURS, TABLE_NOTIFICATIONS, '/' + item.id, 'PATCH', { fields: { [N.read]: readAt } });
        if (!current(capture)) return;
        item.readAt = readAt;
      }
      updateBell();
      if (item.type === 'presence' && !item.closedAt) {
        await openAttendance(item, capture);
      } else if (item.type === 'sikkum') {
        await openCourseReport(item, capture);
      } else {
        renderDialog();
        await refresh(true); // une ancienne proposition peut être pourvue entre-temps
      }
    } catch (_) {
      if (current(capture)) {
        renderDialog();
        showMessage('לא ניתן לפתוח את העדכון כרגע. אפשר לנסות שוב.');
      }
    }
  }
  async function openCourseReport(item, capture) {
    if (hiddenTabsSet.has('sikkum')) {
      renderDialog();
      showMessage('לשונית דוח סיום הקורס אינה זמינה כרגע. יש לפנות להנהלה.');
      return;
    }
    // Relire le statut avant de proposer le bilan, même avec un cache déjà chargé.
    classesPromise = null;
    const loaded = await prefetchClasses();
    if (!current(capture)) return;
    if (!loaded) throw new Error('Chargement des classes impossible');
    const cls = completedClasses().find(function (c) { return c.id === item.source; });
    if (!cls) {
      await refresh(true);
      if (current(capture)) showMessage('הכיתה אינה ממתינה כרגע לדוח סיום קורס.');
      return;
    }
    classesLoaded = true;
    renderSikkumTab();
    renderPresenceTab();
    showTabs();
    activateTabUI('sikkum');
    close();
    const block = document.getElementById('block-' + cls.id);
    if (block) {
      block.classList.add('open');
      block.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  async function openAttendance(item, capture) {
    if (hiddenTabsSet.has('presence')) {
      renderDialog();
      showMessage('לשונית הנוכחות אינה זמינה כרגע. יש לפנות להנהלה.');
      return;
    }
    const loaded = await prefetchClasses();
    if (!current(capture)) return;
    if (!loaded) throw new Error('Chargement des classes impossible');
    if (!classesLoaded) {
      classesLoaded = true;
      renderSikkumTab();
      renderPresenceTab();
    }
    showTabs();
    switchTab('presence');
    if (!current(capture)) return;
    const own = state.classes.find(function (cls) { return String(cls.num) === item.data.classNum; });
    const dateInput = own && document.getElementById('pres-date-' + own.id);
    if (dateInput) {
      dateInput.value = item.data.date;
      document.getElementById('presblock-' + own.id).classList.add('open');
      await loadAndRenderPresenceChecklist(own.id, item.data.date);
      if (!current(capture)) return;
      close();
      document.getElementById('presblock-' + own.id).scrollIntoView({ behavior: 'smooth', block: 'start' });
    } else {
      // Les remplaçants (et les anciennes classes terminées) utilisent le formulaire existant.
      const found = await api(BASE_COURS, TABLE_CLASSES, query(['Numéro de Classe', 'Teacher en texte'],
        '{Numéro de Classe}=' + formulaString(item.data.classNum), undefined, false));
      if (!current(capture)) return;
      if ((found.records || []).length !== 1) throw new Error('Classe introuvable');
      const cls = found.records[0];
      allClassesLight = (allClassesLight || []).filter(function (r) { return r.id !== cls.id; });
      allClassesLight.push({ id: cls.id, num: item.data.classNum, teacher: cls.fields['Teacher en texte'] || '' });
      await selectRemplacementClass(cls.id, item.data.date);
      if (!current(capture)) return;
      close();
      document.getElementById('remplacement-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }
  async function apply(id) {
    if (!/^rec[A-Za-z0-9]{14}$/.test(id || '') || applying.has(id) || !state.teacher) return;
    const capture = captureSession();
    if (model.applications.has(id)) return;
    actionMessage = '';
    applying.add(id);
    renderProposals();
    renderDialog();
    try {
      // Relecture de la vue et du remplacement avant chaque candidature.
      const [visible, record] = await Promise.all([
        getAll(BASE_COURS, TABLE_ABSENCES, query([FLD_ABS_DATE], '', VIEW_REMPLACEMENT)),
        api(BASE_COURS, TABLE_ABSENCES, '/' + id + '?returnFieldsByFieldId=true')
      ]);
      if (!current(capture)) return;
      const f = record.fields;
      if (!visible.some(function (r) { return r.id === id; }) ||
          (f[ABS_REPLACEMENT] || []).length || f[FLD_ABS_DATE] < parisDate() ||
          (f[FLD_ABS_TEACHER] || []).includes(capture.teacher.id)) {
        await refresh(true);
        if (current(capture)) actionMessage = 'ההצעה אינה זמינה למועמדות. הרשימה עודכנה.';
        return;
      }
      const offer = model.offers.get(id);
      if (!offer || !offer.num) throw new Error('Informations de classe absentes');
      const key = id + '|' + capture.teacher.id;
      const existing = await getAll(BASE_COURS, TABLE_CANDIDATURES,
        query([C.key], '{' + C.key + '}=' + formulaString(key)));
      if (!current(capture)) return;
      if (!existing.length) {
        await upsert(TABLE_CANDIDATURES, C.key, [{ fields: {
          [C.key]: key, [C.name]: capture.teacher.name, [C.absence]: [id],
          [C.teacher]: [capture.teacher.id], [C.email]: norm(capture.teacher.email),
          [C.classNum]: offer.num, [C.date]: f[FLD_ABS_DATE], [C.hours]: offer.horaires || '',
          [C.link]: 'https://airtable.com/' + BASE_COURS + '/' + TABLE_ABSENCES + '/' + id
        } }], capture);
      }
      if (!current(capture)) return;
      model.applications.add(id);
      actionMessage = 'המועמדות נשלחה.';
    } catch (_) {
      if (current(capture)) actionMessage = 'לא ניתן לאשר שהמועמדות נשמרה. יש לרענן ולבדוק לפני ניסיון נוסף.';
    } finally {
      if (current(capture)) {
        applying.delete(id);
        renderProposals();
        renderDialog();
      }
    }
  }
  async function presenceSaved(classNum, date) {
    if (!state.teacher) return;
    const capture = captureSession();
    const source = String(classNum).trim() + '_' + date;
    locallySaved.add(source);
    const affected = model.items.filter(function (n) {
      return n.type === 'presence' && n.source === source && !n.closedAt;
    });
    const stamp = new Date().toISOString();
    for (const item of affected) {
      item.closedAt = stamp;
      item.status = 'הנוכחות הושלמה';
    }
    updateBell();
    renderDialog();
    // Ne pas modifier l'historique du rapport ni ses statuts d'e-mail.
    try {
      for (const item of affected) {
        if (!current(capture)) return;
        if (item.id) await api(BASE_COURS, TABLE_NOTIFICATIONS, '/' + item.id, 'PATCH',
          { fields: { [N.closed]: stamp } });
      }
    } catch (_) {
      if (current(capture)) showMessage('הנוכחות נשמרה. מצב התזכורת יתעדכן בבדיקה הבאה.');
    }
  }
  async function courseReportSaved(classId) {
    if (!state.teacher) return;
    const capture = captureSession();
    locallySavedCourses.add(classId);
    model.pendingCourseIds.delete(classId);
    updateCourseReportBadge();
    const stamp = new Date().toISOString();
    const affected = model.items.filter(function (item) {
      return item.type === 'sikkum' && item.source === classId && !item.closedAt;
    });
    for (const item of affected) {
      item.closedAt = stamp;
      item.status = 'דוח סיום הקורס נשלח';
    }
    updateBell();
    renderDialog();
    try {
      for (const item of affected) {
        if (!current(capture)) return;
        if (item.id) await api(BASE_COURS, TABLE_NOTIFICATIONS, '/' + item.id, 'PATCH',
          { fields: { [N.closed]: stamp } });
      }
    } catch (_) {
      if (current(capture)) showMessage('הדוח נשמר. מצב התזכורת יתעדכן בבדיקה הבאה.');
    }
  }
  return {
    headerHtml: headerHtml, start: start, reset: reset, refresh: refresh,
    renderProposals: renderProposals, toggle: toggle, close: close, back: back,
    apply: apply, presenceSaved: presenceSaved, courseReportSaved: courseReportSaved,
    // Fonctions pures exposées pour tester les règles sans accéder aux bases.
    rules: { parisDate: parisDate, addDays: addDays, suggestedAttendanceDate: suggestedAttendanceDate,
      dueInstant: dueInstant,
      reportDue: reportDue, responsibleTeacher: responsibleTeacher, unread: unread,
      html: html, N: N, C: C, H: H, ABS_REPLACEMENT: ABS_REPLACEMENT }
  };
});
