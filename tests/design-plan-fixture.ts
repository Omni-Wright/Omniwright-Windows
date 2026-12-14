import type { StudioDesignPlan } from "../src/ui/design-plan";
export const designPlanFixture: StudioDesignPlan = {
  kind: "product",
  platform: { value: "mobile", source: { quote: "mobile app" } },
  workflow: {
    value: "Log food and select a meal",
    source: { quote: "log food" },
  },
  scope: {
    value: "Two screens with meal selection",
    source: { quote: "two screens" },
  },
  depth: { value: "detailed", source: { quote: "detailed UX" } },
  visualDirection: {
    value: "Light blue brand",
    source: { quote: "blue brand" },
  },
  viewport: { width: 390, height: 844, reason: "Phone portrait" },
  designSystem: {
    colors: {
      primary: "#2458D3",
      onPrimary: "#FFFFFF",
      background: "#F7F9FC",
      surface: "#FFFFFF",
      text: "#142133",
      muted: "#526176",
      border: "#D1D9E3",
      success: "#187A4A",
      warning: "#8A5700",
      error: "#B42318",
    },
    fontFamily: "Inter",
    typeScale: [12, 16, 24],
    spacing: [4, 8, 16],
    radii: [4, 8],
  },
  screens: [
    { name: "Plan Home", purpose: "Review meals" },
    { name: "Plan Add", purpose: "Log food" },
  ],
  states: [
    {
      name: "Plan Add / Meal selector",
      screen: "Plan Add",
      trigger: "Open the meal selector",
      behavior: "Choose a meal or dismiss without losing input",
    },
  ],
  flows: [
    {
      name: "Choose meal",
      steps: ["Plan Home", "Plan Add", "Plan Add / Meal selector", "Plan Add"],
    },
  ],
};
