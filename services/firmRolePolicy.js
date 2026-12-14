export const FIRM_SIGNUP_ROLES=Object.freeze(['admin','firm_admin','strategist','analyst','mailops','user']);
export function normalizeFirmSignupRole(value='admin'){
 const role=String(value||'admin').trim().toLowerCase();
 if(!FIRM_SIGNUP_ROLES.includes(role))throw Object.assign(new Error('Invalid signup role. Platform roles cannot be created through signup.'),{status:400});return role;
}
export const platformAccount=user=>['platform_admin','super_admin','platform_operator'].includes(String(user?.role||'').trim().toLowerCase());
