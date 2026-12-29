import type { UsageSummary } from "@/core/billing";
import type { Contract } from "@/core/contract";
import { dollars, unitPrice } from "@/core/money";

/** The worked example contract from the plan. The first billing tests use it too. */
export const brightwater: Contract = {
  id: "C-0317",
  customer: "Brightwater Clinics",
  start: "2026-01-14",
  end: "2027-01-13",
  alignment: "calendar",
  netDays: 45,
  promoCredit: dollars(500),
  promoCreditFrom: "2026-07-01",
  recurring: [
    {
      id: "platform",
      name: "Platform fee",
      segments: [
        {
          start: "2026-01-14",
          end: "2027-01-13",
          quantity: 1,
          unitPrice: unitPrice(4000),
          reason: "standard",
          clause: "3.1",
        },
      ],
    },
    {
      id: "seats",
      name: "seats",
      segments: [
        {
          start: "2026-01-14",
          end: "2026-04-13",
          quantity: 50,
          unitPrice: 0,
          reason: "free period",
          clause: "3.2",
        },
        {
          start: "2026-04-14",
          end: "2026-07-13",
          quantity: 50,
          unitPrice: unitPrice(60),
          reason: "standard",
          clause: "3.2",
        },
        {
          start: "2026-07-14",
          end: "2027-01-13",
          quantity: 80,
          unitPrice: unitPrice(60),
          reason: "step-up",
          clause: "3.3",
        },
      ],
    },
  ],
  usage: [
    {
      id: "api",
      name: "API calls",
      allowance: 1_000_000,
      overagePrice: unitPrice(0.004),
      clause: "3.4",
    },
  ],
};

export const juneUsage: UsageSummary = { lineId: "api", month: "2026-06-01", quantity: 1_720_000 };

/** API calls in March, April and May. The invoice review compares June with them. */
export const earlierUsage = [1_290_000, 1_340_000, 1_400_000];
