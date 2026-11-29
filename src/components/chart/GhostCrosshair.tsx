import React from 'react';
import { ReferenceLine } from 'recharts';
import { useSharedHoverValue } from '../../stores/shared-hover-store';

export const GhostCrosshair = React.memo(function GhostCrosshair({
  paneId,
  xUnit,
  active,
}: {
  paneId: string;
  xUnit: string | null;
  active: boolean;
}) {
  const ghostX = useSharedHoverValue(paneId, active ? null : xUnit);
  if (ghostX == null || !Number.isFinite(ghostX)) return null;
  return (
    <ReferenceLine
      className="x-ghost-crosshair"
      x={ghostX}
      stroke="color-mix(in oklch, var(--accent) 60%, var(--plot))"
      strokeDasharray="4 4"
      strokeWidth={1}
    />
  );
});
