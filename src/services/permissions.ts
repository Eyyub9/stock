import type { Role } from '@/types/models';
export function can(role:Role, action:'product.write'|'stock.write'|'warehouse.write'|'report.read'|'user.manage') { const rules:Record<Role,string[]>={admin:['product.write','stock.write','warehouse.write','report.read','user.manage'],manager:['product.write','stock.write','warehouse.write','report.read'],staff:['stock.write','report.read']}; return rules[role].includes(action); }
export function requirePermission(role:Role, action:Parameters<typeof can>[1]) { if(!can(role,action)) throw new Error('Bu işlem için yetkiniz bulunmuyor.'); }
