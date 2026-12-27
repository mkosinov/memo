'use client';

export type VisitorOption = { name: string; age: number | null };

export function VisitorSuggestions({
  visitors,
  name,
  selectedId,
  usedIds,
  onSelect,
}: {
  visitors: Iterable<readonly [string, VisitorOption]>;
  name: string;
  selectedId?: string;
  usedIds: ReadonlySet<string | null | undefined>;
  onSelect: (id: string, visitor: VisitorOption) => void;
}) {
  if (selectedId) return null;
  const search = name.trim().toLocaleLowerCase();
  const matches = Array.from(visitors).filter(([id, visitor]) =>
    visitor.name.toLocaleLowerCase().includes(search) && !usedIds.has(id),
  );
  if (!matches.length) return null;

  return (
    <div className="max-h-32 basis-full space-y-1 overflow-y-auto" aria-label="Существующие посетители">
      {matches.map(([id, visitor]) => (
        <button
          key={id}
          type="button"
          className="block rounded border px-2 py-1 text-left text-sm"
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.stopPropagation();
          }}
          onClick={() => onSelect(id, visitor)}
        >
          {visitor.name}{visitor.age != null ? ` (${visitor.age})` : ''}
        </button>
      ))}
    </div>
  );
}
