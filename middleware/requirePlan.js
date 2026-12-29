import { isPlatformAdmin, normalizePlan, resolveFirmEntitlements } from "../services/subscriptionEntitlements.service.js";

const PLAN_LEVELS = {
  free: 0,
  starter: 1,
  pro: 2,
  enterprise: 3,
};

function hasRequiredPlan(currentPlan, requiredPlan) {
  const current = PLAN_LEVELS[normalizePlan(currentPlan)] ?? 0;
  const needed = PLAN_LEVELS[normalizePlan(requiredPlan)] ?? 0;
  return current >= needed;
}

export function requirePlan(requiredPlan = "starter") {
  return async (req, res, next) => {
    if (!req.user?.id) return res.status(401).json({ error: "Authentication required" });
    if (isPlatformAdmin(req.user)) return next();
    let access;
    try {
      access = await resolveFirmEntitlements({firmId:req.user.firm_id,planTier:req.user.plan_tier,user:req.user});
    } catch (error) { return next(error); }
    const currentPlan = access.plan;

    if (!hasRequiredPlan(currentPlan, requiredPlan)) {
      return res.status(403).json({
        error: "Upgrade required",
        message: `This endpoint requires the ${requiredPlan} plan.`,
        currentPlan,
        requiredPlan,
      });
    }

    next();
  };
}

export const requireStarter = requirePlan("starter");
export const requirePro = requirePlan("pro");
export const requireEnterprise = requirePlan("enterprise");
