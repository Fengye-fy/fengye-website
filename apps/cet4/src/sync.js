(function (root) {
  'use strict';
  function merge(base, inc) {
    const resetId = (base.resetId || '') > (inc.resetId || '') ? base.resetId : (inc.resetId || '');
    const a = (base.resetId || '') === resetId ? base : { words: {}, log: {}, checkins: {} };
    const b = (inc.resetId || '') === resetId ? inc : { words: {}, log: {}, checkins: {} };
    const words = { ...a.words }, log = { ...a.log }, checkins = { ...a.checkins, ...b.checkins };
    for (const [key, value] of Object.entries(b.words)) {
      if (!words[key] || (value.u || 0) >= (words[key].u || 0)) words[key] = value;
    }
    for (const [day, value] of Object.entries(b.log)) {
      const old = log[day];
      log[day] = old ? { learned: Math.max(old.learned || 0, value.learned || 0), reviewed: Math.max(old.reviewed || 0, value.reviewed || 0) } : value;
    }
    const su = +inc.settings.u || 0, bu = +base.settings.u || 0;
    const settings = { ...((su > 0 ? su >= bu : bu === 0) ? inc.settings : base.settings) };
    const stu = +inc.settings.tu || 0, btu = +base.settings.tu || 0;
    if (inc.settings.title && (stu > 0 ? stu >= btu : btu === 0)) {
      settings.title = inc.settings.title;
      settings.tu = stu;
    } else if (base.settings.title) {
      settings.title = base.settings.title;
      settings.tu = btu;
    } else { delete settings.title; delete settings.tu; }

    const lexDeleted = { ...base.lexDeleted };
    for (const [name, time] of Object.entries(inc.lexDeleted || {})) lexDeleted[name] = Math.max(lexDeleted[name] || 0, time);
    const lexicons = { ...base.lexicons };
    for (const [name, lexicon] of Object.entries(inc.lexicons || {})) {
      if (!Object.hasOwn(lexicons, name) || (lexicon.ts || 0) >= (lexicons[name].ts || 0)) lexicons[name] = lexicon;
    }
    for (const [name, time] of Object.entries(lexDeleted)) {
      if (lexicons[name] && (lexicons[name].ts || 0) <= time) delete lexicons[name];
    }
    const lu = +inc.lexU || 0, blu = +base.lexU || 0;
    let activeLex = (lu > 0 ? lu >= blu : blu === 0) ? inc.activeLex : base.activeLex;
    if (!Object.hasOwn(lexicons, activeLex)) activeLex = '';
    return { words, log, checkins, settings, lexicons, activeLex, lexU: Math.max(lu, blu), lexDeleted, resetId };
  }
  function nextResetId(current, random) {
    const generation = Number(String(current || '').split(':')[0]) || 0;
    return String(generation + 1).padStart(12, '0') + ':' + random;
  }
  const api = { merge, nextResetId };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.CET4Sync = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
