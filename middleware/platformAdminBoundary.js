import {requireAuth} from './auth.middleware.js';
import {requirePlatformOperator} from './authorization.middleware.js';
export const PLATFORM_ADMIN_API_PREFIXES=Object.freeze([
 '/launch-qa','/launch-readiness','/database-stability','/launch-assets','/beta-onboarding',
 '/launch-data-seeder','/launch-automation','/production-hardening','/beta-admin',
 '/enterprise-leads-admin','/live/test','/admin','/alerts/rules','/alerts/dispatch'
]);
export function mountPlatformAdminBoundary(app){for(const prefix of PLATFORM_ADMIN_API_PREFIXES)app.use('/api'+prefix,requireAuth,requirePlatformOperator);}
