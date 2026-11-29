'use strict';
// 角色 → 权限。要加角色、调权限就改这里
const ROLES = {
  admin: ['site.admin', 'agent.console', 'agent.chat', 'qq.view', 'qq.send', 'cet4.sync', 'users.manage'],
  member: ['cet4.sync']
};

const parseRoles = s => String(s || '').split(',').map(x => x.trim()).filter(x => ROLES[x]);

function permsOf(roles, scope) {
  const list = scope === 'full' ? parseRoles(roles) : ['member'];
  return [...new Set(list.flatMap(r => ROLES[r]))].sort();
}

function sessionScope(user, scope, method) {
  if (scope !== 'full') return 'member';
  if (!parseRoles(user.roles).includes('admin')) return 'full';
  if (method === 'email' && user.email) return 'full';
  if ((method === 'totp' || method === 'device') && user.pw && user.totp) return 'full';
  if (method === 'operator' && (user.email || (user.pw && user.totp))) return 'full';
  return 'member';
}

module.exports = { ROLES, parseRoles, permsOf, sessionScope };
