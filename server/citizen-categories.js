export const CITIZEN_COMPLAINT_CATEGORIES = Object.freeze([
  {id: "roads_lighting", label: "Roads & lighting", description: "Potholes, damaged roads, traffic signals, or streetlights."},
  {id: "water_sewer", label: "Water & sewer", description: "Leaks, flooding, blocked drains, water, or sewer infrastructure."},
  {id: "waste_management", label: "Waste management", description: "Overflowing bins, missed collection, illegal dumping, or litter."},
  {id: "noise_enforcement", label: "Noise & enforcement", description: "Noise, illegal parking, blocked driveways, or public nuisance."},
  {id: "housing_heating", label: "Housing & heating", description: "Unsafe housing conditions, heat, hot water, or building maintenance."},
  {id: "other", label: "Other", description: "A civic issue not represented above."},
]);

export const categoryForId = id => CITIZEN_COMPLAINT_CATEGORIES.find(category => category.id === id) || null;
