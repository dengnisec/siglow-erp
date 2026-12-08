# PI Process Table Sorting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make every PI process table header sort its displayed column without changing the table's other behavior.

**Architecture:** Keep the feature local to `PiProcessTable.tsx`. Add typed column metadata, a comparator that preserves empty values at the end, component-local sort state, and a memoized sorted view derived after search filtering. The underlying rows and export input remain unchanged.

**Tech Stack:** React 19, TypeScript 6, Vite 8, Tailwind CSS

---

### Task 1: Add typed PI process row sorting

**Files:**
- Modify: `src/components/PiProcessTable.tsx:12-38`

- [ ] **Step 1: Establish the current verification baseline**

Run:

```powershell
npm run build
```

Expected: TypeScript and Vite production build pass before the change.

- [ ] **Step 2: Add sort field types and column definitions**

Add a `PiProcessSortKey` union covering all 24 displayed columns and a `SORTABLE_COLUMNS` definition containing each key and current label. Keep the existing label text and column order exactly unchanged.

```ts
type PiProcessSortKey =
  | 'piDate'
  | 'piNo'
  | 'siglowMaterialNo'
  | 'xgyMaterialNo'
  | 'productImage'
  | 'productName'
  | 'quantity'
  | 'unitPrice'
  | 'totalAmount'
  | 'makeOrBuy'
  | 'orderDate'
  | 'contractDeliveryDate'
  | 'planOrContractNo'
  | 'supplierName'
  | 'boxDieCutAt'
  | 'packagingFinalAt'
  | 'supplierDraftAt'
  | 'draftConfirmedAt'
  | 'confirmedDeliveryDate'
  | 'actualDeliveryDate'
  | 'bulkSampleAt'
  | 'loadingDate'
  | 'containerNo'
  | 'fullyShipped'
```

- [ ] **Step 3: Add the minimal comparison functions**

Implement comparison locally in the same file:

```ts
const NUMBER_SORT_KEYS = new Set<PiProcessSortKey>(['quantity', 'unitPrice', 'totalAmount'])
const SHIPPED_ORDER: Record<string, number> = { 否: 0, 部分: 1, 是: 2 }

function sortValue(row: PiProcessRow, key: PiProcessSortKey): string | number {
  if (key === 'productImage') return row.productImage ? 1 : 0
  if (key === 'fullyShipped') return SHIPPED_ORDER[row.fullyShipped || '否']
  return row[key]
}

function comparePiProcessRows(
  a: PiProcessRow,
  b: PiProcessRow,
  key: PiProcessSortKey,
  asc: boolean,
): number {
  const aValue = sortValue(a, key)
  const bValue = sortValue(b, key)
  const aEmpty = aValue === '' || aValue == null
  const bEmpty = bValue === '' || bValue == null
  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1
  if (aEmpty && bEmpty) return 0

  const result = NUMBER_SORT_KEYS.has(key)
    ? Number(aValue) - Number(bValue)
    : String(aValue).localeCompare(String(bValue), 'zh-CN', { numeric: true })
  return asc ? result : -result
}
```

The actual implementation may collapse repetitive column metadata, but must not add shared abstractions outside this component.

### Task 2: Wire sorting into the existing table

**Files:**
- Modify: `src/components/PiProcessTable.tsx:139-287`

- [ ] **Step 1: Add component-local state and sorted derived rows**

Add nullable sort state so the initial order remains unchanged:

```ts
const [sortKey, setSortKey] = useState<PiProcessSortKey | null>(null)
const [sortAsc, setSortAsc] = useState(true)

const sorted = useMemo(() => {
  if (!sortKey) return filtered
  return [...filtered].sort((a, b) => comparePiProcessRows(a, b, sortKey, sortAsc))
}, [filtered, sortKey, sortAsc])

const toggleSort = (key: PiProcessSortKey) => {
  if (sortKey === key) {
    setSortAsc((value) => !value)
    return
  }
  setSortKey(key)
  setSortAsc(true)
}
```

- [ ] **Step 2: Make all headers accessible sorting controls**

Render the existing header labels through a closure inside `PiProcessTable`. Preserve the existing `th` sizing classes, add the direction marker only to the active column, and set `aria-sort` on the header cell:

```tsx
const sortableHeader = (key: PiProcessSortKey, label: string, className = '') => {
  const active = sortKey === key
  return (
    <th className={`${thClass} ${className}`} aria-sort={active ? (sortAsc ? 'ascending' : 'descending') : 'none'}>
      <button type="button" onClick={() => toggleSort(key)} className="cursor-pointer whitespace-nowrap">
        {label}{active ? (sortAsc ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  )
}
```

Keep “产品名称”的 existing `min-w-[140px]` class. Do not change table width, body cells, search, edit controls, empty state, or export button.

- [ ] **Step 3: Render sorted rows without changing export behavior**

Change only the body list from:

```tsx
filtered.map((row) => (
```

to:

```tsx
sorted.map((row) => (
```

Continue passing `filtered` to `exportPiProcessTable` so export behavior remains unchanged.

### Task 3: Verify behavior and scope

**Files:**
- Verify: `src/components/PiProcessTable.tsx`

- [ ] **Step 1: Run lint**

Run:

```powershell
npm run lint
```

Expected: no lint errors introduced by `PiProcessTable.tsx`.

- [ ] **Step 2: Run production build**

Run:

```powershell
npm run build
```

Expected: TypeScript and Vite build complete successfully.

- [ ] **Step 3: Verify in the browser**

Run:

```powershell
npm run dev
```

Verify:

- Initial row order matches the pre-change order.
- Each of the 24 headers sorts ascending on first click and descending on second click.
- Empty values stay last in both directions.
- Product image groups by present/absent.
- Search results can still be sorted.
- Editing fields still saves and does not lose entered values.
- Export remains available and uses its existing filtered input.

- [ ] **Step 4: Review the final diff**

Run:

```powershell
git diff -- src/components/PiProcessTable.tsx
```

Expected: only sorting-related changes appear. Commits are skipped because this repository has no configured Git identity and the user explicitly approved proceeding without commits.
