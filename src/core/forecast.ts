import { arrOn } from "./arr";
import { billingPeriods, recurringCharges } from "./billing";
import type { Contract } from "./contract";
import { addDays, addMonths, type IsoDate, maxDate, monthEnd, monthStart } from "./dates";
import { type Cents, sum } from "./money";
import { renewContract, seatsAtEnd } from "./renewal";

export interface ForecastContract {
  contract: Contract;
  /** The usage charge of an average month. */
  usage: Cents;
  /** The days from the date of an invoice to its payment, from the customer's history. */
  daysToPay: number;
  /** The share that counts. An assumed renewal counts for less than 1. */
  weight: number;
  /**
   * The purchase orders, if the customer needs one for each invoice. An invoice that
   * no order can pay waits for a person, so the forecast does not count it as issued.
   */
  orders?: readonly { starts: IsoDate; ends: IsoDate; left: Cents }[];
}

/** Money that is expected on a date. */
export interface Receipt {
  date: IsoDate;
  amount: Cents;
}

export interface ForecastMonth {
  month: IsoDate;
  /** ARR on the last day of the month. */
  arr: Cents;
  billings: Cents;
  /** Invoices that will wait for a purchase order. They are not in the billings or in the cash. */
  held: Cents;
  collections: Cents;
  spending: Cents;
  /** Cash at the end of the month. */
  cash: Cents;
}

export interface Assumptions {
  /** The share of the contracts that end and then renew at the same price, in percent. */
  renewalRate: number;
  /** The ARR that new sales add each month. */
  newArr: Cents;
}

export const SIGNED_ONLY: Assumptions = { renewalRate: 0, newArr: 0 };

/** Adds an assumed next term to each contract that ends before the forecast does. */
export function withAssumedRenewals(
  contracts: readonly ForecastContract[],
  until: IsoDate,
  renewalRate: number,
): ForecastContract[] {
  if (renewalRate <= 0) return [...contracts];
  const renewed = new Set(contracts.map(({ contract }) => contract.renews));
  const assumed = contracts
    .filter(({ contract }) => contract.end < until && !renewed.has(contract.id))
    .map((item) => ({
      ...item,
      contract: renewContract(
        item.contract,
        { months: 12, priceChange: 0, seats: seatsAtEnd(item.contract) },
        `${item.contract.id} assumed`,
      ),
      weight: (item.weight * renewalRate) / 100,
    }));
  return [...contracts, ...assumed];
}

/** Lists the invoices that a contract will issue after a date, with fixed fees and average usage. */
function futureInvoices({ contract, usage }: ForecastContract, after: IsoDate): Receipt[] {
  return billingPeriods(contract)
    .filter((period) => period.start > after)
    .map((period) => {
      // An invoice carries the usage of the month before it, if the contract was in force then.
      const hasUsage = addDays(monthStart(period.start), -1) >= contract.start;
      return {
        date: period.start,
        amount:
          sum(recurringCharges(contract, period).map((charge) => charge.amount)) +
          (hasUsage ? usage : 0),
      };
    });
}

/**
 * Forecasts each month from the contracts. With no assumptions it counts only what
 * customers signed. Spending stays at its recent average. Everything here is an
 * estimate, and the page says so.
 */
export function buildForecast(input: {
  today: IsoDate;
  months: number;
  contracts: readonly ForecastContract[];
  /** Invoices that are issued and not paid, with the date on which the money is expected. */
  open: readonly Receipt[];
  cash: Cents;
  /** The spending of an average month. */
  spending: Cents;
  assumptions: Assumptions;
}): ForecastMonth[] {
  const { assumptions, today } = input;
  const first = monthStart(today);
  const last = monthEnd(addMonths(first, input.months - 1));
  const contracts = withAssumedRenewals(input.contracts, last, assumptions.renewalRate);
  const billed: Receipt[] = [];
  const held: Receipt[] = [];
  const collected: Receipt[] = input.open.map((receipt) => ({
    ...receipt,
    date: maxDate(receipt.date, today),
  }));
  for (const item of contracts) {
    const orders = item.orders?.map((order) => ({ ...order }));
    for (const invoice of futureInvoices(item, today)) {
      const amount = Math.round(invoice.amount * item.weight);
      if (orders) {
        // The same rule as for a real invoice: one order must pay the whole amount.
        const order = orders.find(
          ({ ends, left, starts }) =>
            starts <= invoice.date && invoice.date <= ends && left >= amount,
        );
        if (!order) {
          held.push({ date: invoice.date, amount });
          continue;
        }
        order.left -= amount;
      }
      billed.push({ date: invoice.date, amount });
      collected.push({ date: addDays(invoice.date, item.daysToPay), amount });
    }
  }
  const inMonth = (list: readonly Receipt[], month: IsoDate) =>
    sum(list.filter(({ date }) => monthStart(date) === month).map(({ amount }) => amount));

  let cash = input.cash;
  return Array.from({ length: input.months }, (_, index): ForecastMonth => {
    const month = addMonths(first, index);
    // New sales start next month. Each month's sales bill a twelfth of their ARR a month,
    // and the money arrives a month later.
    const newMonthly = Math.round((assumptions.newArr * index) / 12);
    const newPaid = Math.round((assumptions.newArr * Math.max(0, index - 1)) / 12);
    const collections = inMonth(collected, month) + newPaid;
    // The rest of the current month spends only its share.
    const spending = index === 0 ? Math.round(input.spending * restOfMonth(today)) : input.spending;
    cash += collections - spending;
    return {
      month,
      arr:
        Math.round(
          sum(contracts.map((item) => arrOn(item.contract, monthEnd(month)) * item.weight)),
        ) +
        assumptions.newArr * index,
      billings: inMonth(billed, month) + newMonthly,
      held: inMonth(held, month),
      collections,
      spending,
      cash,
    };
  });
}

function restOfMonth(today: IsoDate): number {
  const days = Number(monthEnd(today).slice(8));
  return (days - Number(today.slice(8))) / days;
}
