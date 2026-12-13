import { useEffect, useRef } from 'react';
import { registerObsidianSlot } from '../lib/obsidianHost';

/**
 * A place in Basalt's window where an Obsidian plugin's settings tab or view shows. The plugin's
 * frame stays where it is (moving an iframe reloads it); Basalt lays it over this box instead.
 */
export function ObsidianSlot({ id, surface, label }: { id: string; surface: 'settings' | 'view'; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => (ref.current ? registerObsidianSlot(id, surface, ref.current) : undefined), [id, surface]);
  return <div ref={ref} className={`obsidian-slot ${surface}`} role="region" aria-label={label} />;
}
