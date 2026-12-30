/** Short tasks for a new visitor. The text also appears above the page of the task. */
export const TASKS = {
  transfer: {
    title: "Match a transfer that pays three invoices",
    why: "You are the billing specialist, who approves payment matches.",
    todo: "Ask the agent for a match, read its evidence, and approve one set of invoices.",
  },
  credit: {
    title: "Approve a credit for a metering error",
    why: "You are the controller. A billing specialist prepared this, so another role must approve it.",
    todo: "Read the reason and the amount, then approve or reject. An approval posts the entry.",
  },
  order: {
    title: "Find out why a purchase order runs out early",
    why: "You are the account owner, who asks the customer for a new order in time.",
    todo: "Compare the purchase order with what the customer pays each month, then answer below.",
  },
  contract: {
    title: "Confirm the terms that the agent read from a contract",
    why: "You are the controller, who accepts terms that are not standard.",
    todo: "Let the agent read the contract if it has not, check the terms against the clauses, then confirm or reject. The contract and the CRM disagree in one place.",
  },
  bill: {
    title: "Resolve a bill that does not match its order",
    why: "You are the controller, who decides on bills that the comparison held.",
    todo: "Let the agent read the bill if it has not, and compare the bill, the order and the delivery. Then pay for what arrived, or reject the bill.",
  },
  renewal: {
    title: "Renew a contract that ends soon",
    why: "You are the account owner, who prepares each renewal.",
    todo: "Ask the agent for a proposal and read its reasons. Send the terms for approval, then change your role to controller and approve them. The forecast on the Planning page moves.",
  },
  close: {
    title: "Close the books for July",
    why: "You are the controller. The CFO signs off at the end, so change your role for the last step.",
    todo: "Stop new entries, explain the bank fee, accept the text on the large movements, then sign off as the CFO.",
  },
} as const;

export type TaskKind = keyof typeof TASKS;

export function isTask(value: unknown): value is TaskKind {
  return typeof value === "string" && Object.hasOwn(TASKS, value);
}
