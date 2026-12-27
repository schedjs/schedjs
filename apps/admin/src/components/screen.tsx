import { createContext, useContext, useState, type ReactNode } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '../../../../packages/registry/items/card/react/card.js';
import { Separator } from '../../../../packages/registry/items/separator/react/separator.js';
import {
  DataTable,
  type DataTableColumn,
  type DataTableProps,
} from '../../../../packages/registry/items/data-table/react/data-table.js';
import { entityPath, routePath } from '../router.js';
import { DEFAULT_PAGE_SIZE } from '../page-size.js';
import { Alert } from './alert.js';

/**
 * Shared screen contract (decision: list = DataTable, detail = /<route>/<id>):
 * every collection screen renders through ListScreen, every entity page through
 * DetailScreen. Screens differ only in columns, toolbar and facts.
 */
export interface AppNav {
  appBase: string;
  go: (target: string) => void;
}

export const NavContext = createContext<AppNav>({ appBase: '/', go: () => {} });

export function AppLink({ target, children }: { target: string; children: ReactNode }) {
  const nav = useContext(NavContext);
  return (
    <a
      href={routePath(nav.appBase, target)}
      className="font-medium text-foreground underline-offset-4 hover:underline"
      onClick={(e: { preventDefault: () => void }) => {
        e.preventDefault();
        nav.go(target);
      }}
    >
      {children}
    </a>
  );
}

/** First-column entity link: name -> /<route>/<id>. */
export function EntityLink({ route, id, children }: { route: string; id: string; children: ReactNode }) {
  return <AppLink target={entityPath(route as never, id)}>{children}</AppLink>;
}

export function ListScreen({
  id,
  title,
  toolbar,
  actions,
  note,
  children,
}: {
  id: string;
  title: string;
  /** Left side of the toolbar row: search and filters. */
  toolbar?: ReactNode;
  /** Right side of the toolbar row: create/refresh buttons. */
  actions?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20">
      <CardHeader>
        <CardTitle id={`${id}-heading`}>{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {typeof note === 'string' ? note ? <Alert>{note}</Alert> : null : note}
        {toolbar || actions ? (
          <div className="flex flex-wrap items-center gap-2">
            {toolbar}
            {actions ? <div className="ml-auto flex flex-wrap items-center gap-2">{actions}</div> : null}
          </div>
        ) : null}
        {children}
      </CardContent>
    </Card>
  );
}

export function DetailScreen({
  id,
  backTarget,
  backLabel,
  title,
  badges,
  actions,
  note,
  children,
}: {
  id: string;
  backTarget: string;
  backLabel: string;
  title: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Card id={id} aria-labelledby={`${id}-heading`} className="scroll-mt-20">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <AppLink target={backTarget}>← {backLabel}</AppLink>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle id={`${id}-heading`}>{title}</CardTitle>
          {badges}
          <span className="flex-1" />
          {actions}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <Separator />
        {typeof note === 'string' ? note ? <Alert>{note}</Alert> : null : note}
        {children}
      </CardContent>
    </Card>
  );
}

/**
 * Client-side paged table: slices rows to the page; the DataTable item owns the
 * pager row (Previous/Next, page info, right-aligned rows-per-page combobox).
 */
export function PagedTable<TRow extends Record<string, unknown>>({
  columns,
  rows,
  emptyLabel,
  loading,
  error,
  getRowId,
  renderExpanded,
}: Pick<DataTableProps<TRow>, 'columns' | 'rows' | 'emptyLabel' | 'loading' | 'error' | 'getRowId' | 'renderExpanded'>) {
  const [pageSize, setPageSize] = useState(DEFAULT_PAGE_SIZE);
  const [page, setPage] = useState(1);
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const current = Math.min(page, pageCount);
  const slice = rows.slice((current - 1) * pageSize, current * pageSize);
  const columnList: DataTableColumn<TRow>[] = columns;
  return (
    <div className="flex flex-col gap-3">
      <DataTable
        columns={columnList}
        rows={slice}
        totalRows={rows.length}
        page={current}
        pageSize={pageSize}
        loading={loading ?? false}
        {...(error ? { error } : {})}
        {...(emptyLabel ? { emptyLabel } : {})}
        {...(getRowId ? { getRowId } : {})}
        {...(renderExpanded ? { renderExpanded } : {})}
        showToolbar={false}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
      />
    </div>
  );
}

/** Key-value facts card of a detail page: bordered panel, title, one plain row per fact. */
export function Facts({ items, title = 'Details' }: { items: Array<{ label: string; value: ReactNode }>; title?: string }) {
  return (
    <section className="flex flex-col gap-4 rounded-[16px] border border-border bg-card p-5">
      <h2 className="text-base font-semibold text-foreground">{title}</h2>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[minmax(8rem,11rem)_1fr]">
        {items.map((item) => (
          <div key={item.label} className="contents">
            <dt className="text-muted-foreground">{item.label}</dt>
            <dd className="min-w-0 break-words text-foreground">{item.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
