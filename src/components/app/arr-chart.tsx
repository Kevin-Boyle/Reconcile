import { formatDate, type IsoDate } from "@/core/dates";
import { type Cents, formatWhole } from "@/core/money";

const WIDTH = 640;
const HEIGHT = 220;
const PAD = { top: 14, right: 16, bottom: 26, left: 64 };
const STEP = 20_000_000;

/**
 * Shows ARR at the end of each month. The solid line counts only signed contracts.
 * The dashed line adds the assumptions, and it is absent if there are none.
 */
export function ArrChart(props: { months: IsoDate[]; signed: Cents[]; assumed: Cents[] | null }) {
  const { assumed, months, signed } = props;
  const all = [...signed, ...(assumed ?? [])];
  // The axis does not start at zero, so the labels on it say where it starts.
  const low = Math.floor(Math.min(...all) / STEP) * STEP;
  const high = Math.max(Math.ceil(Math.max(...all) / STEP) * STEP, low + STEP);
  const x = (index: number) =>
    PAD.left + (index / Math.max(1, months.length - 1)) * (WIDTH - PAD.left - PAD.right);
  const y = (value: Cents) =>
    PAD.top + (1 - (value - low) / (high - low)) * (HEIGHT - PAD.top - PAD.bottom);
  const path = (values: Cents[]) =>
    values.map((value, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(value).toFixed(1)}`).join("");
  const month = (date: IsoDate) => formatDate(date, { year: true }).replace(/ \d+,/, "");
  const first = months[0] ?? "";
  const last = months.at(-1) ?? "";
  return (
    <figure className="overflow-x-auto px-5 sm:px-6">
      <svg
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        className="w-full min-w-80 max-w-3xl"
        role="img"
        aria-label={`ARR at the end of each month, from ${month(first)} to ${month(last)}. The table below has each amount.`}
      >
        {[low, (low + high) / 2, high].map((value) => (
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
              {formatWhole(value)}
            </text>
          </g>
        ))}
        <text x={PAD.left} y={HEIGHT - 6} className="fill-muted text-[11px]">
          {month(first)}
        </text>
        <text
          x={WIDTH - PAD.right}
          y={HEIGHT - 6}
          textAnchor="end"
          className="fill-muted text-[11px]"
        >
          {month(last)}
        </text>
        {assumed && (
          <path
            d={path(assumed)}
            fill="none"
            strokeWidth="2"
            strokeDasharray="4 5"
            className="stroke-series-2"
          />
        )}
        <path d={path(signed)} fill="none" strokeWidth="2" className="stroke-series-1" />
        {signed.map((value, i) => (
          <circle
            key={months[i]}
            cx={x(i)}
            cy={y(value)}
            r="4"
            className="fill-series-1 stroke-2 stroke-panel"
          >
            <title>{`${month(months[i] ?? "")}: ${formatWhole(value)} signed`}</title>
          </circle>
        ))}
        {assumed?.map((value, i) => (
          <circle
            key={months[i]}
            cx={x(i)}
            cy={y(value)}
            r="3"
            className="fill-panel stroke-2 stroke-series-2"
          >
            <title>{`${month(months[i] ?? "")}: ${formatWhole(value)} with the assumptions`}</title>
          </circle>
        ))}
      </svg>
      <figcaption className="flex flex-wrap gap-x-5 text-[13px] text-soft">
        <span className="flex items-center gap-2">
          <span className="w-5 border-series-1 border-t-2" /> Signed contracts only
        </span>
        {assumed && (
          <span className="flex items-center gap-2">
            <span className="w-5 border-series-2 border-t-2 border-dashed" /> With the assumptions
          </span>
        )}
      </figcaption>
    </figure>
  );
}
