import type { IsoDate } from "@/core/dates";
import { type Cents, dollars } from "@/core/money";

export type Habit = "early" | "on time" | "late" | "very late" | "in batches";

export interface DemoCustomer {
  name: string;
  habit: Habit;
  monthlyFee: Cents;
  billDay: number;
  /** Days from the invoice date to the due date. */
  terms: number;
  starts: IsoDate;
}

const row = (
  name: string,
  habit: Habit,
  fee: number,
  billDay: number,
  starts: IsoDate,
  terms = 30,
): DemoCustomer => ({ name, habit, monthlyFee: dollars(fee), billDay, starts, terms });

/** All of these companies are invented. Alder Finch Freight is the 25th, in its own file. */
export const demoCustomers: readonly DemoCustomer[] = [
  row("Bramblecote Dental Group", "on time", 2400, 1, "2025-03-01"),
  row("Copperline Title", "early", 5150, 1, "2025-03-01"),
  row("Dunmarrow Insurance", "late", 7300, 1, "2025-03-01"),
  row("Eastwick Plumbing Supply", "on time", 1280, 3, "2025-03-01"),
  row("Farrowgate Clinics", "in batches", 3650, 5, "2025-03-01"),
  row("Gladewater Credit Union", "early", 9800, 1, "2025-04-01"),
  row("Hollin Bridge Legal", "late", 4420, 8, "2025-04-01"),
  row("Ivoryton Mortgage", "on time", 6890, 10, "2025-05-01"),
  row("Juniper Ridge Veterinary", "on time", 960, 12, "2025-05-01"),
  row("Kestrel Bay Shipping", "very late", 5480, 1, "2025-06-01"),
  row("Larkmoor Property", "on time", 3120, 15, "2025-06-01"),
  row("Millbrook Staffing", "in batches", 4275, 7, "2025-07-01"),
  row("Northfold Pharmacy", "early", 2760, 18, "2025-07-01"),
  row("Oxbow Machine Works", "late", 1935, 20, "2025-08-01"),
  row("Pinnacle Row Architects", "on time", 2180, 22, "2025-08-01"),
  row("Quillhaven Publishing", "on time", 1540, 1, "2025-09-01"),
  // Net 90 terms, against a standard of net 30.
  row("Redthorn Hospital Network", "on time", 18_600, 1, "2025-09-01", 90),
  row("Saltmarsh Logistics", "late", 6240, 14, "2025-10-01"),
  row("Tamarind Foods", "early", 3890, 16, "2025-11-01"),
  row("Underhill School District", "on time", 7025, 1, "2025-11-01", 45),
  row("Vantry Aviation Parts", "on time", 4710, 25, "2026-01-01"),
  row("Westerleigh Accounting", "early", 1190, 27, "2026-02-01"),
  row("Yarrow Street Bakery Co", "on time", 640, 9, "2026-03-01"),
  row("Zephyr Hill Energy", "late", 8350, 11, "2026-05-01"),
];
