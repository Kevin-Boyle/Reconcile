import { formatDate, type IsoDate } from "@/core/dates";
import { type Cents, formatCents, formatWhole } from "@/core/money";
import { Panel, PanelTitle, RecordId, RowHead, Table, Td, Th } from "../ui";

export interface BurnDownPoint {
  date: IsoDate;
  left: Cents;
}

const WIDTH = 640;
const HEIGHT = 200;
const PAD = { top: 12, right: 12, bottom: 24, left: 56 };

/** Shows what is left on a purchase order, and when it runs out. */
export function BurnDown(props: {
  number: string;
  value: Cents;
  starts: IsoDate;
  ends: IsoDate;
  points: BurnDownPoint[];
  /** What happens if each month costs the recent average. */
  forecast: BurnDownPoint[];
  text: string;
}) {
  const time = (date: IsoDate) => Date.parse(date);
  const from = time(props.starts);
  const span = time(props.ends) - from;
  const x = (date: IsoDate) =>
    PAD.left + ((time(date) - from) / span) * (WIDTH - PAD.left - PAD.right);
  const y = (left: Cents) =>
    PAD.top + (1 - Math.max(0, left) / props.value) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (points: BurnDownPoint[]) =>
    points
      .map((p, i) => `${i ? "L" : "M"}${x(p.date).toFixed(1)} ${y(p.left).toFixed(1)}`)
      .join("");
  const last = props.points.at(-1);
  return (
    <Panel className="flex flex-col gap-3 overflow-hidden pt-5">
      <div className="px-5 sm:px-6">
        <PanelTitle note={props.text}>
          Purchase order <RecordId>{props.number}</RecordId>
        </PanelTitle>
      </div>
      <figure className="overflow-x-auto px-5 sm:px-6">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="w-full min-w-80 max-w-3xl"
          role="img"
          aria-label={`${props.text} The table below has each amount.`}
        >
          {[0, props.value / 2, props.value].map((value) => (
            <g key={value}>
              <line
                x1={PAD.left}
                x2={WIDTH - PAD.right}
                y1={y(value)}
                y2={y(value)}
                className="stroke-line"
              />
              <text
                x={PAD.left - 8}
                y={y(value) + 4}
                textAnchor="end"
                className="fill-muted text-[11px]"
              >
                {formatWhole(Math.round(value))}
              </text>
            </g>
          ))}
          <text x={PAD.left} y={HEIGHT - 6} className="fill-muted text-[11px]">
            {formatDate(props.starts)}
          </text>
          <text
            x={WIDTH - PAD.right}
            y={HEIGHT - 6}
            textAnchor="end"
            className="fill-muted text-[11px]"
          >
            {formatDate(props.ends, { year: true })}
          </text>
          {last && (
            <path
              d={path([last, ...props.forecast])}
              fill="none"
              strokeWidth="2"
              strokeDasharray="4 5"
              className="stroke-muted"
            />
          )}
          <path d={path(props.points)} fill="none" strokeWidth="2" className="stroke-accent" />
          {props.points.map((point) => (
            <circle
              key={point.date}
              cx={x(point.date)}
              cy={y(point.left)}
              r="4"
              className="fill-accent stroke-2 stroke-panel"
            >
              <title>{`${formatDate(point.date)}: ${formatCents(point.left)} left`}</title>
            </circle>
          ))}
        </svg>
        <figcaption className="flex flex-wrap gap-x-5 text-[13px] text-soft">
          <span className="flex items-center gap-2">
            <span className="w-5 border-accent border-t-2" /> Left after each invoice
          </span>
          <span className="flex items-center gap-2">
            <span className="w-5 border-muted border-t-2 border-dashed" /> Forecast at the recent
            average
          </span>
        </figcaption>
      </figure>
      <details>
        <summary className="px-5 py-3 text-accent sm:px-6">Show the amounts</summary>
        <div className="border-line border-t">
          <Table label="Left on the purchase order">
            <thead>
              <tr>
                <Th>Date</Th>
                <Th right>Left</Th>
              </tr>
            </thead>
            <tbody>
              {props.points.map((point) => (
                <tr key={point.date}>
                  <RowHead>{formatDate(point.date, { year: true })}</RowHead>
                  <Td right>{formatCents(point.left)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      </details>
    </Panel>
  );
}
