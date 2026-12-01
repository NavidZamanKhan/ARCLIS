import { useEffect, useId, useMemo, useState } from 'react';
import {
  Check, ChevronDown, ChevronLeft, ChevronRight, Copy, Download, FlaskConical, Maximize2, Minimize2, RotateCw, Search, X,
} from 'lucide-react';

import { Button, CompactSelect } from '../components/controls.jsx';
import {
  astChildren, astLabel, formatPassName, quantity, readPhase, searchAst, views,
} from './analysisArtifacts.js';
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

function useCopyFeedback() {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  async function copy(text) {
    try {
      await navigator.clipboard?.writeText(text);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return [copied, copy];
}

function IrColumn({ title, initializers, rows, navigate }) {
  const allRows = [...initializers, ...rows];
  return (
    <div className="lab-opt-pane">
      <div className="lab-opt-pane-head">
        <h4>{title}</h4>
        <span className="lab-phase-count">{allRows.length}</span>
      </div>
      <div className="lab-opt-code-list">
        {allRows.length === 0 ? (
          <p className="analysis-note lab-empty">No instructions.</p>
        ) : allRows.map((row, index) => (
          <div key={index} className="lab-opt-code-row">
            <span className="lab-opt-ln" aria-hidden="true">{index + 1}</span>
            <Location range={row.range} navigate={navigate}>
              <code>{row.label}</code>
            </Location>
            <span className="lab-pill" data-kind={row.category}>{row.detail}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function OptimizationView({ phase, filteredTransforms, navigate }) {
  const [copied, copy] = useCopyFeedback();
  const { stats, applied, originalInitializers, originalRows, optimizedInitializers, optimizedRows, optimizedText, isNoOp } = phase;
  const beforeTotal = stats.originalInitializers + stats.originalInstructions;
  const afterTotal = stats.optimizedInitializers + stats.optimizedInstructions;
  const pct = beforeTotal > 0 && stats.removed > 0 ? Math.round((stats.removed / beforeTotal) * 100) : 0;

  return (
    <div className="lab-opt-view">
      <div className="lab-opt-summary">
        <div className="lab-opt-metrics" role="group" aria-label="Optimization instruction summary">
          <div className="lab-opt-metric">
            <span className="lab-opt-metric-label">Original IR</span>
            <strong className="lab-opt-metric-value">{beforeTotal}</strong>
          </div>
          <div className="lab-opt-metric">
            <span className="lab-opt-metric-label">Optimized IR</span>
            <strong className="lab-opt-metric-value">{afterTotal}</strong>
          </div>
          <div className="lab-opt-metric">
            <span className="lab-opt-metric-label">Removed</span>
            <strong className="lab-opt-metric-value" data-positive={stats.removed > 0}>
              {stats.removed > 0 ? `-${stats.removed} (${pct}%)` : '0'}
            </strong>
          </div>
        </div>
        <Button variant="secondary" icon={copied ? Check : Copy} className="lab-action-btn"
          onClick={() => copy(optimizedText)}>
          {copied ? 'Copied IR' : 'Copy optimized IR'}
        </Button>
      </div>

      {isNoOp ? (
        <p className="lab-opt-noop" role="note">
          No safe optimizations applied — original three-address code was preserved unchanged.
        </p>
      ) : (
        <div className="lab-opt-passes" aria-label="Applied optimization passes">
          {applied.map((pass) => (
            <span key={pass} className="lab-pill lab-pass-pill">{formatPassName(pass)}</span>
          ))}
        </div>
      )}

      <div className="lab-opt-compare">
        <IrColumn title="Original IR (Phase 04)" initializers={originalInitializers} rows={originalRows} navigate={navigate} />
        <IrColumn title="Optimized IR (Phase 05)" initializers={optimizedInitializers} rows={optimizedRows} navigate={navigate} />
      </div>

      {filteredTransforms.length > 0 && (
        <div className="lab-table-section">
          <h4>Transformations <span>{filteredTransforms.length}</span></h4>
          <PagedResults items={filteredTransforms}>
            {(page, start) => (
              <div className="lab-table-wrap">
                <table className="lab-table lab-transform-table">
                  <thead>
                    <tr>
                      <th scope="col">Pass &amp; change</th>
                      <th scope="col">Reason</th>
                      <th scope="col">Source</th>
                    </tr>
                  </thead>
                  <tbody>
                    {page.map((item, idx) => (
                      <tr key={start + idx}>
                        <td>
                          <div className="lab-transform-cell">
                            <span className="lab-pill lab-pass-pill">{formatPassName(item.pass)}</span>
                            <code className="lab-transform-before">{item.before}</code>
                            <code className="lab-transform-after">{item.after}</code>
                          </div>
                        </td>
                        <td>{item.reason}</td>
                        <td className="analysis-line">
                          <Location range={item.range} navigate={navigate}>
                            <span>{sourceLabel(item.range)}</span>
                          </Location>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </PagedResults>
        </div>
      )}
    </div>
  );
}

function downloadAssembly(assembly, sourcePath) {
  const stem = (sourcePath || 'program').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') || 'program';
  const blob = new Blob([assembly], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = stem + '.s';
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function TargetCodeView({ phase, sourcePath, query }) {
  const [copied, copy] = useCopyFeedback();
  const visibleLines = useMemo(() => {
    if (!query) return phase.lines;
    return phase.lines.filter((entry) => entry.text.toLowerCase().includes(query));
  }, [phase.lines, query]);

  return (
    <div className="lab-asm-view">
      <div className="lab-asm-toolbar">
        <div className="lab-asm-badges" aria-label="Target architecture details">
          <span className="lab-pill">{phase.architecture}</span>
          <span className="lab-pill">AT&amp;T syntax</span>
          <span className="lab-pill">{phase.callingConvention}</span>
          <span className="lab-pill">{quantity(phase.lineCount, 'line')}</span>
        </div>
        <div className="lab-asm-actions">
          <Button variant="secondary" icon={copied ? Check : Copy} className="lab-action-btn"
            onClick={() => copy(phase.assembly)}>
            {copied ? 'Copied' : 'Copy assembly'}
          </Button>
          <Button variant="secondary" icon={Download} className="lab-action-btn"
            onClick={() => downloadAssembly(phase.assembly, sourcePath)}>
            Download .s
          </Button>
        </div>
      </div>

      {visibleLines.length === 0 ? (
        <p className="analysis-note lab-empty">No assembly lines match your search.</p>
      ) : (
        <div className="lab-asm-code-wrap" role="region" aria-label="Generated x86-64 assembly">
          <pre className="lab-asm-code">
            {visibleLines.map((line) => (
              <div key={line.line} className="lab-asm-line">
                <span className="lab-asm-ln" aria-hidden="true">{line.line}</span>
                <span className="lab-asm-text">
                  {line.tokens.length === 0 ? ' ' : line.tokens.map((tok, i) => (
                    <span key={i} className={`lab-asm-tok-${tok.kind}`}>{tok.text}</span>
                  ))}
                </span>
              </div>
            ))}
          </pre>
        </div>
      )}

      {phase.limitations?.length > 0 && (
        <details className="lab-scope-guide lab-asm-limits">
          <summary>Target code generation scope &amp; notes</summary>
          <ul>
            {phase.limitations.map((note, idx) => <li key={idx}>{note}</li>)}
          </ul>
        </details>
      )}
    </div>
  );
}

function matchesQuery(query, ...values) {
  return values.some((value) => value != null && String(value).toLowerCase().includes(query));
}

function filterRows(rows, query, category) {
  if (!query && !category) return rows;
  return rows.filter((row) => (!category || row.category === category) && (
    !query || matchesQuery(query, row.label, row.detail, row.message, row.code, row.category, row.before, row.after, row.reason, sourceLabel(row.range))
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
    case 'Optimization': return (!python && report.optimization?.stats)
      ? report.optimization.stats.optimizedInitializers + report.optimization.stats.optimizedInstructions
      : 0;
    case 'Target Code': return (!python && report.codegen) ? (report.codegen.lineCount ?? 0) : 0;
    default: return null;
  }
}

function ResultView({ view, report, navigate, python, sourcePath }) {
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
  const isOptReady = view.name === 'Optimization' && Boolean(phase.stats);
  const isAsmReady = view.name === 'Target Code' && Boolean(phase.lines);
  const count = isAsmReady
    ? phase.lines.filter((line) => !query || line.text.toLowerCase().includes(query)).length
    : selected.rows.length + selected.scopes.length + selected.initializers.length + selected.nodes.length;
  const hasRecords = Boolean(report.ast && view.name === 'AST')
    || isOptReady
    || isAsmReady
    || Boolean(phase.rows?.length || phase.scopes?.length || phase.initializers?.length);
  const inputLabel = 'Search ' + view.label.toLowerCase();
  const filtering = Boolean(query || category);

  return (
    <div className="lab-result-view">
      <div className="lab-phase-heading">
        <h3>
          {view.phaseNumber && <span className="lab-phase-title-num" aria-hidden="true">Phase {view.phaseNumber}</span>}
          {view.label}
          {view.name === 'Tokens' && phase.rows.length > 0 && <span>{selected.rows.length}</span>}
        </h3>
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
              <option value="">
                {(() => {
                  const noun = phase.filterLabel.split(' ').at(-1).toLowerCase();
                  return 'All ' + (noun.endsWith('s') ? noun + 'es' : noun + 's');
                })()}
              </option>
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
        {isOptReady && (
          <OptimizationView phase={phase} filteredTransforms={selected.rows} navigate={navigate} />
        )}
        {isAsmReady && (
          <TargetCodeView phase={phase} sourcePath={sourcePath} query={query} />
        )}
        {!isOptReady && !isAsmReady && !renderTree && count === 0 && (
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
        {!isOptReady && selected.initializers.length > 0 && (
          <ResultTable title="Initializers" items={selected.initializers} columns={phase.columns} navigate={navigate} viewName={view.name} />
        )}
        {!isOptReady && selected.rows.length > 0 && (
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

function AnalysisResults({ report, navigate, python, sourcePath }) {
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
              <span className="lab-phase-btn-label">
                {entry.phaseNumber && <span className="lab-phase-num" aria-hidden="true">{entry.phaseNumber}</span>}
                <span>{entry.name}</span>
              </span>
              {badge != null && (badge > 0 || !isDiag) && (
                <span className={isDiag ? 'lab-diagnostic-count' : 'lab-phase-count'} aria-hidden="true">{badge}</span>
              )}
            </button>
          );
        })}
      </div>
      <ResultView key={view.name} view={view} report={report} navigate={navigate} python={python} sourcePath={sourcePath} />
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
            <span>{python ? 'Native Python 3.12' : 'Six-phase Educational C'}</span>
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
              <p>All six compiler phases (Flex lexer, Bison AST, semantic analyzer, three-address IR, IR optimizer, and Linux x86-64 System V AMD64 target code generator) cover scalar declarations, functions, blocks, conditionals, loops, calls, and common expressions.</p>
              <p>Pointers, arrays, casts, macro expansion, and header contents are outside this subset. Run uses GCC in the Docker sandbox for full C compilation.</p>
            </details>
          )}
        </div>
      )}
      {!snapshot && <p className="analysis-note lab-empty">Open a C or Python file and select Analyze.</p>}
      {complete && <AnalysisResults report={report} navigate={stale ? null : navigate} python={python} sourcePath={snapshot?.path} />}
    </section>
  );
}
