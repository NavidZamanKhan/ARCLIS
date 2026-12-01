import { useEffect, useId, useMemo, useState } from 'react';
import {
  ChevronDown, ChevronLeft, ChevronRight, FlaskConical, Maximize2, Minimize2, RotateCw, Search, X,
} from 'lucide-react';

import { Button, CompactSelect } from '../components/controls.jsx';
import { astChildren, astLabel, quantity, readPhase, searchAst, views } from './analysisArtifacts.js';
import '../styles/compiler-lab.css';

const pageSize = 32;
const emptyRows = [];

function PagedResults({ items, children }) {
  const [page, setPage] = useState(0);
  useEffect(() => {
    setPage(0);
  }, [items]);

  const count = Math.ceil(items.length / pageSize);
  const safePage = Math.min(page, Math.max(0, count - 1));
  const start = safePage * pageSize;
  return (
    <>
      {count > 1 && (
        <div className="analysis-pages" role="group" aria-label="Result pages">
          <button type="button" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
            <ChevronLeft size={14} aria-hidden="true" /> Previous
          </button>
          <span aria-live="polite">{safePage + 1} / {count}</span>
          <button type="button" disabled={safePage + 1 === count} onClick={() => setPage(safePage + 1)}>
            Next <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {children(items.slice(start, start + pageSize), start)}
    </>
  );
}

function sourceLabel(range) {
  return range?.start ? 'L' + range.start.line + ':' + range.start.column : '—';
}

function Location({ range, navigate, children, labelledBy }) {
  return (
    <button type="button" className="analysis-location" disabled={!navigate || !range}
      aria-labelledby={labelledBy} title={navigate && range ? 'Jump to source' : undefined} onClick={() => navigate(range)}>
      {children}
      {!labelledBy && range?.start && <span className="analysis-line">{sourceLabel(range)}</span>}
    </button>
  );
}

function ResultTable({ title, items, columns, navigate, heading = true, viewName = '' }) {
  const id = useId();
  return (
    <div className="lab-table-section">
      {heading && <h4 id={id}>{title} <span>{items.length}</span></h4>}
      <PagedResults items={items}>
        {(page, start) => (
          <div className="lab-table-wrap">
            <table className="lab-table" aria-labelledby={id}>
              {!heading && <caption className="sr-only" id={id}>{title} {items.length}</caption>}
              <thead>
                <tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr>
              </thead>
              <tbody>
                {page.map((row, index) => {
                  const name = id + '-row-' + (start + index);
                  const detail = name + '-detail';
                  const source = name + '-source';
                  const pill = viewName === 'Tokens' || viewName === 'IR';
                  return (
                    <tr key={start + index}>
                      <td>
                        <Location range={row.range} navigate={navigate} labelledBy={[name, detail, source].join(' ')}>
                          <code id={name}>{row.label}</code>
                        </Location>
                      </td>
                      <td id={detail}>
                        {pill ? <span className="lab-pill" data-kind={row.category}>{row.detail}</span> : row.detail}
                      </td>
                      <td id={source} className="analysis-line">{sourceLabel(row.range)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </PagedResults>
    </div>
  );
}

function NodeLocation({ node, field, navigate, parent }) {
  const label = astLabel(node);
  return (
    <Location range={node.range} navigate={navigate}>
      <span className="lab-node-name">
        {node.kind}{label != null && <code>{label}</code>}
        {field && <small>{parent ? parent + ' / ' : ''}{field}</small>}
      </span>
    </Location>
  );
}

function AstNode({ node, field, navigate, root, defaultExpanded }) {
  const [expanded, setExpanded] = useState(Boolean(root || defaultExpanded));
  const children = useMemo(() => astChildren(node), [node]);
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <li className="analysis-branch">
      <div className="analysis-node">
        {children.length > 0 ? (
          <button type="button" className="analysis-expand" aria-expanded={expanded}
            aria-label={(expanded ? 'Collapse ' : 'Expand ') + node.kind} onClick={() => setExpanded(!expanded)}>
            <Chevron size={16} aria-hidden="true" />
          </button>
        ) : <span className="lab-tree-spacer" />}
        <NodeLocation node={node} field={field} navigate={navigate} />
      </div>
      {expanded && children.length > 0 && (
        <PagedResults items={children}>
          {(page, start) => (
            <ul className="analysis-list">
              {page.map((child, index) => (
                <AstNode key={start + index} {...child} navigate={navigate} defaultExpanded={defaultExpanded} />
              ))}
            </ul>
          )}
        </PagedResults>
      )}
    </li>
  );
}

function Diagnostics({ items, navigate }) {
  return (
    <PagedResults items={items}>
      {(page, start) => (
        <ul className="analysis-list lab-diagnostics">
          {page.map((item, index) => (
            <li key={start + index} data-severity={item.severity ?? 'error'}>
              <Location range={item.range} navigate={navigate}>
                <span>
                  <small>{item.phase} · {item.code}</small>
                  <span className="lab-diagnostic-message">{item.message}</span>
                </span>
              </Location>
            </li>
          ))}
        </ul>
      )}
    </PagedResults>
  );
}

function matchesQuery(query, ...values) {
  return values.some((value) => value != null && String(value).toLowerCase().includes(query));
}

function filterRows(rows, query, category) {
  if (!query && !category) return rows;
  return rows.filter((row) => (!category || row.category === category) && (
    !query || matchesQuery(query, row.label, row.detail, row.message, row.code, row.category, sourceLabel(row.range))
  ));
}

function phaseCount(report, name, python) {
  switch (name) {
    case 'Tokens': return report.tokens?.length ?? 0;
    case 'Symbols': return report.syntax_valid ? (report.symbols?.length ?? 0) : 0;
    case 'Diagnostics': return report.diagnostics?.length ?? 0;
    case 'IR': return (!python && report.ir)
      ? (report.ir.initializers?.length ?? 0) + (report.ir.instructions?.length ?? 0)
      : 0;
    default: return null;
  }
}

function ResultView({ view, report, navigate, python }) {
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [treeState, setTreeState] = useState({ revision: 0, expandAll: false });
  const phase = useMemo(() => readPhase(report, view.name, python), [report, view, python]);
  const query = search.trim().toLowerCase();
  const selected = useMemo(() => ({
    rows: filterRows(phase.rows ?? emptyRows, query, category),
    scopes: filterRows(phase.scopes ?? emptyRows, query, category),
    initializers: filterRows(phase.initializers ?? emptyRows, query, category),
    nodes: view.name === 'AST' && report.ast && query
      ? searchAst(report.ast, (...values) => matchesQuery(query, ...values))
      : emptyRows,
  }), [phase, view, report, query, category]);

  const categories = useMemo(() => Array.from(new Set(
    [...(phase.rows ?? emptyRows), ...(phase.initializers ?? emptyRows)].map((row) => row.category).filter(Boolean),
  )).sort(), [phase]);
  const renderTree = view.name === 'AST' && report.ast && !query;
  const count = selected.rows.length + selected.scopes.length + selected.initializers.length + selected.nodes.length;
  const hasRecords = Boolean(report.ast && view.name === 'AST')
    || Boolean(phase.rows?.length || phase.scopes?.length || phase.initializers?.length);
  const inputLabel = 'Search ' + view.label.toLowerCase();
  const filtering = Boolean(query || category);

  return (
    <div className="lab-result-view">
      <div className="lab-phase-heading">
        <h3>{view.label}{view.name === 'Tokens' && phase.rows.length > 0 && <span>{selected.rows.length}</span>}</h3>
        <p>{view.description}</p>
        {view.name === 'Symbols' && python && <p>Select a symbol to jump to its scope.</p>}
      </div>
      {hasRecords && (
        <div className="lab-filters">
          <label className="lab-search">
            <Search size={16} aria-hidden="true" />
            <input type="search" aria-label={inputLabel} placeholder={inputLabel} value={search}
              onChange={(event) => setSearch(event.target.value)} />
          </label>
          {categories.length > 1 && (
            <CompactSelect aria-label={phase.filterLabel} value={category} onChange={(event) => setCategory(event.target.value)}>
              <option value="">All {phase.filterLabel.split(' ').at(-1).toLowerCase()}s</option>
              {categories.map((option) => <option key={option}>{option}</option>)}
            </CompactSelect>
          )}
          {renderTree && (
            <div className="lab-tree-controls" role="group" aria-label="AST tree controls">
              <button type="button" onClick={() => setTreeState((s) => ({ revision: s.revision + 1, expandAll: true }))}>
                Expand all
              </button>
              <button type="button" onClick={() => setTreeState((s) => ({ revision: s.revision + 1, expandAll: false }))}>
                Collapse all
              </button>
            </div>
          )}
          {filtering && <span className="lab-match-count" aria-live="polite">{quantity(count, 'result')}</span>}
        </div>
      )}
      <div className="lab-artifacts">
        {!renderTree && count === 0 && (
          <p className="analysis-note lab-empty">{hasRecords && filtering ? 'No results match your filters.' : phase.empty}</p>
        )}
        {renderTree && (
          <ul className="analysis-list lab-tree" key={treeState.revision}>
            <AstNode node={report.ast} navigate={navigate} root defaultExpanded={treeState.expandAll} />
          </ul>
        )}
        {selected.nodes.length > 0 && (
          <PagedResults items={selected.nodes}>
            {(page, start) => (
              <ul className="analysis-list lab-tree">
                {page.map((result, index) => (
                  <li key={start + index}><NodeLocation {...result} navigate={navigate} /></li>
                ))}
              </ul>
            )}
          </PagedResults>
        )}
        {selected.initializers.length > 0 && (
          <ResultTable title="Initializers" items={selected.initializers} columns={phase.columns} navigate={navigate} viewName={view.name} />
        )}
        {selected.rows.length > 0 && (
          view.name === 'Diagnostics' ? <Diagnostics items={selected.rows} navigate={navigate} />
            : <ResultTable title={phase.groupLabel} items={selected.rows} columns={phase.columns}
                navigate={navigate} heading={view.name !== 'Tokens'} viewName={view.name} />
        )}
        {selected.scopes.length > 0 && (
          <ResultTable title="Scopes" items={selected.scopes} columns={['Scope', 'Name and parent', 'Source']} navigate={navigate} />
        )}
      </div>
    </div>
  );
}

function AnalysisResults({ report, navigate, python }) {
  const [view, setView] = useState(report.diagnostics.length ? views[3] : views[0]);
  return (
    <div className="lab-layout">
      <div className="analysis-views" role="group" aria-label="Analysis result view">
        {views.map((entry) => {
          const badge = phaseCount(report, entry.name, python);
          const isDiag = entry.name === 'Diagnostics';
          return (
            <button type="button" key={entry.name} aria-pressed={view === entry}
              onClick={() => setView(entry)}>
              <span>{entry.name}</span>
              {badge != null && (badge > 0 || !isDiag) && (
                <span className={isDiag ? 'lab-diagnostic-count' : 'lab-phase-count'} aria-hidden="true">{badge}</span>
              )}
            </button>
          );
        })}
      </div>
      <ResultView key={view.name} view={view} report={report} navigate={navigate} python={python} />
    </div>
  );
}

export function AnalysisInspector({ state, stale, navigate, onClose, expanded = false, onToggleExpand, onAnalyze }) {
  const { snapshot, status, report, message } = state ?? {};
  const python = snapshot?.language === 'python';
  const complete = status === 'complete';
  const ExpandIcon = expanded ? Minimize2 : Maximize2;
  return (
    <section className="analysis-inspector compiler-lab" aria-label={snapshot ? (python ? 'Python analysis' : 'C analysis') : undefined}>
      <header className="lab-header">
        <div className="lab-identity">
          <FlaskConical size={19} aria-hidden="true" />
          <h2>Compiler Lab</h2>
        </div>
        <div className="lab-header-actions">
          {onToggleExpand && (
            <button type="button" className="lab-close" aria-pressed={expanded}
              aria-label={expanded ? 'Split Compiler Lab' : 'Expand Compiler Lab'}
              title={expanded ? 'Split view' : 'Expand Compiler Lab'} onClick={onToggleExpand}>
              <ExpandIcon size={16} aria-hidden="true" />
            </button>
          )}
          {onClose && (
            <button type="button" className="lab-close" aria-label="Close Compiler Lab" title="Close Compiler Lab" onClick={onClose}>
              <X size={18} aria-hidden="true" />
            </button>
          )}
        </div>
        {snapshot && (
          <div className="lab-metadata">
            <p className="analysis-file" title={snapshot.path}>{snapshot.path}</p>
            <span>{python ? 'Native Python 3.12' : 'Educational C'}</span>
          </div>
        )}
      </header>
      {snapshot && (
        <div className="lab-summary">
          {status === 'running' && <p className="analysis-note" role="status">Analyzing source…</p>}
          {status === 'error' && <p className="analysis-note analysis-error" role="alert">{message}</p>}
          {complete && (
            <p className={'analysis-note' + (stale ? ' analysis-stale' : '')} role="status">
              {stale ? 'Results are stale. Analyze again to update them.'
                : report.diagnostics.length ? quantity(report.diagnostics.length, 'diagnostic') : 'Analysis complete'}
            </p>
          )}
          {(stale || status === 'error') && onAnalyze && (
            <Button variant="secondary" icon={RotateCw} className="lab-reanalyze" onClick={onAnalyze}>Re-analyze</Button>
          )}
          {complete && !python && (
            <details className="lab-scope-guide">
              <summary>Supported C subset</summary>
              <p>The Flex scanner and Bison parser cover scalar declarations, functions, blocks, conditionals, loops, calls, and common expressions.</p>
              <p>Pointers, arrays, casts, macro expansion, and header contents are outside this subset. Run uses GCC for full C compilation.</p>
            </details>
          )}
        </div>
      )}
      {!snapshot && <p className="analysis-note lab-empty">Open a C or Python file and select Analyze.</p>}
      {complete && <AnalysisResults report={report} navigate={stale ? null : navigate} python={python} />}
    </section>
  );
}
