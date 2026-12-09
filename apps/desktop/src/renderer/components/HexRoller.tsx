// A honey hexagon rolling over uneven ground: the assistant's "thinking" state.
// The ground scrolls left while the hexagon turns in place; its height keyframes
// (hex-bob in app.css) are worked out so an edge or corner always rests on the ground.
const GROUND = '0,24 12,21 24,23 36,18 48,21 60,25 72,22 84,24 96,21 108,23 120,18 132,21 144,25 156,22 168,24';
const HEX = '7,0 3.5,6.06 -3.5,6.06 -7,0 -3.5,-6.06 3.5,-6.06';

export function HexRoller({ label = 'Thinking' }: { label?: string }) {
  return (
    <div className="hex-roller" role="status">
      <svg viewBox="0 0 72 28" width="90" height="35" aria-hidden="true">
        <polyline className="hex-ground" points={GROUND} />
        <g transform="translate(30 0)">
          <g className="hex-bob">
            <polygon className="hex-spin" points={HEX} />
          </g>
        </g>
      </svg>
      <span>{label}…</span>
    </div>
  );
}
