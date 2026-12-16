// Deterministic operations policy. Values can be overridden per deployment
// without changing a complaint's recorded score or deadline retrospectively.
const configured = (name, fallback) => {
  try { return {...fallback, ...JSON.parse(process.env[name] || "{}")} } catch { return fallback; }
};

export const PRIORITY_POLICY = configured("HOTSPOT_PRIORITY_POLICY", {
  urgencyWeight: 40, ageWeight: 25, repeatWeight: 20, areaWeight: 15,
  criticalAt: 85, highAt: 65, moderateAt: 40,
});
export const SLA_POLICY = configured("HOTSPOT_SLA_POLICY", {
  warningFraction: 0.75,
  hours: {Critical: 4, High: 24, Moderate: 72, Medium: 72, Low: 120},
  categoryHours: {"Public safety": 4, "Heat/Hot Water": 24, "Sewer Maintenance": 48},
});

const urgency = category => {
  const value = String(category || "").toLowerCase();
  if (/(fire|gas|collapse|safety|hazard|emergency)/.test(value)) return 1;
  if (/(heat|water|sewer|flood|electric|blocked)/.test(value)) return .75;
  if (/(noise|parking|sweeping)/.test(value)) return .35;
  return .5; // unknown category is neutral, never assumed risk-free
};
const age = (createdAt, now) => Math.min(1, Math.max(0, (now - new Date(createdAt).getTime()) / (7 * 86400000)));
const repeat = count => count == null ? .5 : Math.min(1, Math.max(0, Number(count) / 6));
const impact = count => count == null ? .5 : Math.min(1, Math.max(0, Number(count) / 20));

export function priorityFrom({category, createdAt, repeatCount, areaCount, now = Date.now()}) {
  const factors = {
    urgency: urgency(category), age: age(createdAt, now), repeats: repeat(repeatCount), areaImpact: impact(areaCount),
  };
  const score = Math.round(
    factors.urgency * PRIORITY_POLICY.urgencyWeight + factors.age * PRIORITY_POLICY.ageWeight +
    factors.repeats * PRIORITY_POLICY.repeatWeight + factors.areaImpact * PRIORITY_POLICY.areaWeight,
  );
  const level = score >= PRIORITY_POLICY.criticalAt ? "Critical" : score >= PRIORITY_POLICY.highAt ? "High" : score >= PRIORITY_POLICY.moderateAt ? "Moderate" : "Low";
  return {score, level, factors, policy: {weights: {urgency: PRIORITY_POLICY.urgencyWeight, age: PRIORITY_POLICY.ageWeight, repeats: PRIORITY_POLICY.repeatWeight, areaImpact: PRIORITY_POLICY.areaWeight}}};
}

export function slaFor({category, priority, createdAt = new Date()}) {
  const hours = Number(SLA_POLICY.categoryHours?.[category]) || Number(SLA_POLICY.hours?.[priority]) || Number(SLA_POLICY.hours.Low);
  const created = new Date(createdAt);
  const dueAt = new Date(created.getTime() + hours * 3600000);
  const warningAt = new Date(created.getTime() + hours * 3600000 * Number(SLA_POLICY.warningFraction || .75));
  return {hours, dueAt, warningAt};
}

export function slaState(dueAt, warningAt, now = Date.now()) {
  if (!dueAt) return {state: "UNSET", remainingMs: null};
  const remainingMs = new Date(dueAt).getTime() - now;
  if (remainingMs < 0) return {state: "OVERDUE", remainingMs, overdueMs: -remainingMs};
  if (warningAt && new Date(warningAt).getTime() <= now) return {state: "WARNING", remainingMs};
  return {state: "ON_TRACK", remainingMs};
}
