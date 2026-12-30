import type { Contract, RecurringLine, Segment } from "@/core/contract";
import { addDays, addMonths, type IsoDate } from "@/core/dates";
import { type Cents, dollars, unitPrice } from "@/core/money";
import { brightwater } from "./brightwater";

export type Habit = "early" | "on time" | "late" | "very late" | "in batches";

/** How much of a meter a customer uses. The simulator reads this. */
export interface Meter {
  lineId: string;
  /** Units in the first month. */
  first: number;
  /** Example: 0.01 means one percent more each month. */
  growth: number;
  /** Exact totals for some months. They replace the calculated ones. */
  fixed?: Record<string, number>;
}

export interface DemoCustomer {
  habit: Habit;
  contract: Contract;
  meter?: Meter;
  paysByCard?: boolean;
  purchaseOrders?: { number: string; value: Cents; starts: IsoDate; ends: IsoDate }[];
}

const SEAT_PRICE = 40;
/** The length of most contracts, in months. A few run for two years. */
const MONTHS = 36;
/** 1.5% a month, stored as a yearly rate. */
const LATE_CHARGE = { annualRateBps: 1800, graceDays: 5 };

/** Splits a monthly fee into a platform fee and seats at a fixed price. */
function make(
  id: number,
  name: string,
  habit: Habit,
  fee: number,
  start: IsoDate,
  options: {
    terms?: number;
    usage?: number;
    growth?: number;
    seats?: SeatChange[];
    months?: number;
  } = {},
): DemoCustomer {
  const end = addDays(addMonths(start, options.months ?? MONTHS), -1);
  const seats = Math.floor(fee / 2 / SEAT_PRICE);
  const segment = (values: Partial<Segment>): Segment => ({
    start,
    end,
    quantity: 1,
    unitPrice: 0,
    reason: "standard",
    ...values,
  });
  const recurring: RecurringLine[] = [
    {
      id: "platform",
      name: "Platform fee",
      segments: [segment({ unitPrice: unitPrice(fee - seats * SEAT_PRICE) })],
    },
    { id: "seats", name: "seats", segments: [] },
  ];
  // Each change starts after a number of contract months and lasts until the next one.
  const all: SeatChange[] = [
    { month: 0, seats, price: SEAT_PRICE, reason: "standard" },
    ...(options.seats ?? []).map((change) => ({ ...change, seats: seats + change.seats })),
  ];
  const changes = all.filter((change, i) => all[i + 1]?.month !== change.month);
  changes.forEach((change, i) => {
    const next = changes[i + 1];
    recurring[1]?.segments.push(
      segment({
        start: addMonths(start, change.month),
        end: next ? addDays(addMonths(start, next.month), -1) : end,
        quantity: change.seats,
        unitPrice: unitPrice(change.price),
        reason: change.reason,
      }),
    );
  });
  return {
    habit,
    contract: {
      id: `C-0${id}`,
      customer: name,
      start,
      end,
      // A contract that starts on the first bills by calendar month. The others keep their own day.
      alignment: start.endsWith("-01") ? "calendar" : "anniversary",
      netDays: options.terms ?? 30,
      promoCredit: 0,
      // A customer that pays in batches agreed no late charge clause.
      ...(habit !== "in batches" && { lateCharge: LATE_CHARGE }),
      recurring,
      usage: options.usage
        ? [{ id: "api", name: "API calls", allowance: 1_000_000, overagePrice: unitPrice(0.004) }]
        : [],
    },
    ...(options.usage && {
      meter: { lineId: "api", first: options.usage, growth: options.growth ?? 0.01 },
    }),
  };
}

interface SeatChange {
  month: number;
  /** Seats more or fewer than at the start. */
  seats: number;
  price: number;
  reason: Segment["reason"];
}

const seats = (
  month: number,
  change: number,
  reason: Segment["reason"],
  price = SEAT_PRICE,
): SeatChange => ({ month, seats: change, price, reason });

/** The worked example from the plan. Its July invoice comes to $10,467.10. */
const brightwaterCustomer: DemoCustomer = {
  habit: "on time",
  contract: brightwater,
  meter: {
    lineId: "api",
    first: 1_650_000,
    growth: 0.01,
    fixed: {
      "2026-01": 510_000,
      "2026-02": 960_000,
      "2026-03": 1_290_000,
      "2026-04": 1_340_000,
      "2026-05": 1_400_000,
      "2026-06": 1_720_000,
    },
  },
};

/** All of these companies are invented. Alder Finch Freight is in its own file. */
const customers: readonly DemoCustomer[] = [
  // Four contracts run for two years, so they come up for renewal during the demo.
  make(301, "Bramblecote Dental Group", "on time", 2400, "2025-03-01", { months: 24 }),
  make(302, "Copperline Title", "early", 5150, "2025-03-01", { usage: 1_120_000 }),
  make(303, "Dunmarrow Insurance", "late", 7300, "2025-03-01", {
    usage: 1_260_000,
    months: 24,
  }),
  make(304, "Eastwick Plumbing Supply", "on time", 1280, "2025-03-03"),
  make(305, "Farrowgate Clinics", "in batches", 3650, "2025-03-05"),
  make(306, "Gladewater Credit Union", "early", 9800, "2025-04-01", {
    usage: 1_400_000,
    seats: [seats(12, 60, "step-up")],
  }),
  make(307, "Hollin Bridge Legal", "late", 4420, "2025-04-08", { months: 24 }),
  {
    // The second order runs out several months before it ends.
    ...make(308, "Ivoryton Mortgage", "on time", 6890, "2025-05-10", {
      usage: 1_150_000,
      growth: 0.03,
    }),
    purchaseOrders: [
      { number: "PO-4471", value: dollars(120_000), starts: "2025-05-10", ends: "2026-05-09" },
      { number: "PO-5820", value: dollars(56_000), starts: "2026-05-10", ends: "2027-05-09" },
    ],
  },
  make(309, "Juniper Ridge Veterinary", "on time", 960, "2025-05-12"),
  make(310, "Kestrel Bay Shipping", "very late", 5480, "2025-06-01", { months: 24 }),
  make(311, "Larkmoor Property", "on time", 3120, "2025-06-15"),
  make(312, "Millbrook Staffing", "in batches", 4275, "2025-07-07"),
  make(313, "Northfold Pharmacy", "early", 2760, "2025-07-18"),
  make(314, "Oxbow Machine Works", "late", 1935, "2025-08-20"),
  make(315, "Pinnacle Row Architects", "on time", 2180, "2025-08-22"),
  make(316, "Quillhaven Publishing", "on time", 1540, "2025-09-01"),
  brightwaterCustomer,
  // Net 90 terms, against a standard of net 30.
  make(318, "Redthorn Hospital Network", "on time", 18_600, "2025-09-01", {
    terms: 90,
    usage: 1_900_000,
  }),
  make(319, "Saltmarsh Logistics", "late", 6240, "2025-10-14", { usage: 1_080_000 }),
  make(320, "Tamarind Foods", "early", 3890, "2025-11-16"),
  make(321, "Underhill School District", "on time", 7025, "2025-11-01", {
    terms: 45,
    seats: [seats(8, -20, "step-down")],
  }),
  make(322, "Vantry Aviation Parts", "on time", 4710, "2026-01-25", { usage: 1_210_000 }),
  make(323, "Westerleigh Accounting", "early", 1190, "2026-02-27", {
    seats: [seats(0, 0, "promotional price", 30), seats(6, 0, "standard")],
  }),
  make(324, "Yarrow Street Bakery Co", "on time", 640, "2026-03-09"),
  make(325, "Zephyr Hill Energy", "late", 8350, "2026-05-11", {
    seats: [seats(2, 150, "temporary burst"), seats(4, 0, "standard")],
  }),
];

/** Small customers pay by card. */
const PAYS_BY_CARD = new Set(["C-0304", "C-0309", "C-0316", "C-0323", "C-0324"]);

export const demoCustomers: readonly DemoCustomer[] = customers.map((customer) => ({
  ...customer,
  paysByCard: PAYS_BY_CARD.has(customer.contract.id),
}));
