/* Work Hours Tracker - pure data logic (merge, ids, dates).
 * No DOM, no network: loaded by the page before app.js (global `WHCore`)
 * and by the Node tests (module.exports). */
(function (root) {
  'use strict';

  /* ---------- Generic record merge (sessions, projects) ----------
   * Rules, per id:
   *  - present on one side only -> kept (union: nothing ever vanishes)
   *  - both stamped (updatedAt)  -> newer wins; tie -> deleted wins, else cloud
   *  - only one side stamped     -> the stamped one (legacy data is older)
   *  - neither stamped (legacy)  -> cloud (matches the old app's behavior)
   */
  function pickRecord(local, cloud) {
    if (!local) return cloud;
    if (!cloud) return local;
    const lu = local.updatedAt || '', cu = cloud.updatedAt || '';
    if (lu && cu) {
      if (cu > lu) return cloud;
      if (lu > cu) return local;
      if (local.deleted && !cloud.deleted) return local;
      return cloud;
    }
    if (lu) return local;
    if (cu) return cloud;
    return cloud;
  }

  function recKey(r) {
    return r && r.id != null ? 'id:' + r.id : 'json:' + JSON.stringify(r);
  }

  function mergeById(localArr, cloudArr) {
    const out = new Map();
    (Array.isArray(localArr) ? localArr : []).forEach(r => {
      if (r && typeof r === 'object') out.set(recKey(r), r);
    });
    (Array.isArray(cloudArr) ? cloudArr : []).forEach(r => {
      if (!r || typeof r !== 'object') return;
      const k = recKey(r);
      out.set(k, pickRecord(out.get(k), r));
    });
    return Array.from(out.values());
  }

  /* ---------- Day notes ----------
   * Storage stays backward compatible: `dayNotes` is still { 'YYYY-MM-DD': 'text' }
   * (old app versions read it as-is), and a parallel `dayNotesMeta`
   * { 'YYYY-MM-DD': { updatedAt, deleted } } carries timestamps. A deleted note
   * keeps '' as its text so old clients also see it as cleared. */
  function mergeDayNotes(localNotes, localMeta, cloudNotes, cloudMeta) {
    localNotes = localNotes || {}; localMeta = localMeta || {};
    cloudNotes = cloudNotes || {}; cloudMeta = cloudMeta || {};
    const notes = {}, meta = {};
    const keys = new Set(Object.keys(localNotes).concat(Object.keys(localMeta), Object.keys(cloudNotes), Object.keys(cloudMeta)));
    keys.forEach(k => {
      const lt = typeof localNotes[k] === 'string' ? localNotes[k] : '';
      const ct = typeof cloudNotes[k] === 'string' ? cloudNotes[k] : '';
      const lm = localMeta[k] && localMeta[k].updatedAt ? localMeta[k] : null;
      const cm = cloudMeta[k] && cloudMeta[k].updatedAt ? cloudMeta[k] : null;
      let text, m = null;
      if (lm || cm) {
        const win = pickRecord(lm && { side: 'l', updatedAt: lm.updatedAt, deleted: !!lm.deleted },
                               cm && { side: 'c', updatedAt: cm.updatedAt, deleted: !!cm.deleted });
        if (win.side === 'l') { text = lt; m = lm; } else { text = ct; m = cm; }
        if (m.deleted) text = '';
        m = { updatedAt: m.updatedAt }; if (win.deleted) m.deleted = true;
      } else {
        // legacy, no timestamps anywhere: never drop text
        if (lt === ct) text = lt;
        else if (!lt) text = ct;
        else if (!ct) text = lt;
        else if (lt.indexOf(ct) !== -1) text = lt;
        else if (ct.indexOf(lt) !== -1) text = ct;
        else text = lt + '\n\n' + ct;
      }
      notes[k] = text;
      if (m) meta[k] = m;
    });
    return { notes, meta };
  }

  /* ---------- Default project ---------- */
  function mergeDefault(local, cloud) {
    // local / cloud: { id, updatedAt }
    if (!cloud || !cloud.id) return local;
    if (!local || !local.id) return cloud;
    const w = pickRecord({ id: local.id, updatedAt: local.updatedAt || '' }, { id: cloud.id, updatedAt: cloud.updatedAt || '' });
    return { id: w.id, updatedAt: w.updatedAt || undefined };
  }

  /* A single synced setting: { value, updatedAt }. A missing value is "not set"
   * (old files and old app versions never have it); otherwise newest wins,
   * tie -> cloud, as for records. */
  function mergeValue(local, cloud) {
    const has = x => !!x && x.value !== undefined && x.value !== null;
    if (!has(cloud)) return has(local) ? local : null;
    if (!has(local)) return cloud;
    return pickRecord(local, cloud);
  }

  /* ---------- Whole documents ----------
   * doc: { sessions, projects, defaultProjectId, defaultProjectUpdatedAt, dayNotes, dayNotesMeta,
   *        dailyGoalMinutes, dailyGoalUpdatedAt }
   * Every field is optional (old cloud files lack the *Meta / *UpdatedAt ones).
   * Never mutates its inputs. The result always contains every session and
   * project id from both sides. */
  function mergeDocs(local, cloud) {
    local = local || {}; cloud = cloud || {};
    const sessions = mergeById(local.sessions, cloud.sessions)
      .sort((a, b) => String(a.start || '').localeCompare(String(b.start || '')));
    const projects = mergeById(local.projects, cloud.projects);
    const def = mergeDefault(
      { id: local.defaultProjectId, updatedAt: local.defaultProjectUpdatedAt },
      { id: cloud.defaultProjectId, updatedAt: cloud.defaultProjectUpdatedAt }) || {};
    const dn = mergeDayNotes(local.dayNotes, local.dayNotesMeta, cloud.dayNotes, cloud.dayNotesMeta);
    const out = { sessions, projects, defaultProjectId: def.id, dayNotes: dn.notes, dayNotesMeta: dn.meta };
    if (def.updatedAt) out.defaultProjectUpdatedAt = def.updatedAt;
    const goal = mergeValue(
      { value: local.dailyGoalMinutes, updatedAt: local.dailyGoalUpdatedAt },
      { value: cloud.dailyGoalMinutes, updatedAt: cloud.dailyGoalUpdatedAt });
    if (goal) {
      out.dailyGoalMinutes = goal.value;
      if (goal.updatedAt) out.dailyGoalUpdatedAt = goal.updatedAt;
    }
    return out;
  }

  function mergeAll(docs) {
    return (docs || []).reduce((acc, d) => mergeDocs(acc, d), {});
  }

  /* Canonical form for "is an upload needed?" comparisons (ignores order and exportedAt) */
  function canonical(doc) {
    doc = doc || {};
    const byId = arr => (Array.isArray(arr) ? arr.slice() : []).sort((a, b) => recKey(a).localeCompare(recKey(b)));
    const sortObj = o => { const r = {}; Object.keys(o || {}).sort().forEach(k => { r[k] = o[k]; }); return r; };
    const sortDeep = v => Array.isArray(v) ? v.map(sortDeep)
      : (v && typeof v === 'object') ? Object.keys(v).sort().reduce((r, k) => { r[k] = sortDeep(v[k]); return r; }, {}) : v;
    return JSON.stringify(sortDeep({
      sessions: byId(doc.sessions), projects: byId(doc.projects),
      defaultProjectId: doc.defaultProjectId || null, defaultProjectUpdatedAt: doc.defaultProjectUpdatedAt || null,
      dayNotes: sortObj(doc.dayNotes), dayNotesMeta: sortObj(doc.dayNotesMeta),
      dailyGoalMinutes: doc.dailyGoalMinutes == null ? null : doc.dailyGoalMinutes,
      dailyGoalUpdatedAt: doc.dailyGoalUpdatedAt || null
    }));
  }
  function docsEqual(a, b) { return canonical(a) === canonical(b); }

  /* ---------- Ids ---------- */
  function newId(prefix) {
    const c = root.crypto;
    if (c && typeof c.randomUUID === 'function') return prefix + c.randomUUID();
    return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }

  /* ---------- Dates ----------
   * Manual entry: start on `dateStr` at `startHHMM`; end at `endHHMM` on the same
   * local calendar day, or on the next calendar day when end <= start (crosses
   * midnight). Uses local calendar arithmetic, so DST days are exact. */
  function computeRange(dateStr, startHHMM, endHHMM) {
    const [y, mo, d] = String(dateStr).split('-').map(Number);
    const [sh, sm] = String(startHHMM).split(':').map(Number);
    const [eh, em] = String(endHHMM).split(':').map(Number);
    const start = new Date(y, mo - 1, d, sh, sm);
    let end = new Date(y, mo - 1, d, eh, em);
    if (end <= start) end = new Date(y, mo - 1, d + 1, eh, em);
    return { start, end, seconds: Math.round((end - start) / 1000) };
  }

  const api = { pickRecord, mergeById, mergeDayNotes, mergeDefault, mergeValue, mergeDocs, mergeAll, canonical, docsEqual, newId, computeRange };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.WHCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
