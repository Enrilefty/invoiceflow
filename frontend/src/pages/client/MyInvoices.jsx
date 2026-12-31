import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api/client';
import { formatMoney, formatDate } from '../../utils/formatters';
import { StatusBadge } from '../../components/Modal';

export function MyInvoicesPage() {
  const [view, setView] = useState('');
  const [page, setPage] = useState(1);
  // Page count from the latest successful response, tagged with its filter.
  const [pagination, setPagination] = useState(null);
  const [invoices, setInvoices] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setInvoices(null);
    api.get('/invoices', { params: { page, limit: 100, view }, signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setInvoices(data.invoices);
        setPagination({ view, pages: data.pages });
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(err.response?.data?.message || 'Failed to load invoices');
      });
    return () => controller.abort();
  }, [page, view]);

  return (
    <div>
      <div className="topbar">
        <h1>My invoices</h1>
        <select style={{ width: 'auto' }} value={view} aria-label="Show invoices" onChange={e => { setPagination(null); setPage(1); setView(e.target.value); }}>
          <option value="">All invoices</option><option value="outstanding">Outstanding</option><option value="overdue">Overdue</option>
        </select>
      </div>
      {error ? (
        <div className="error-text" role="alert">{error}</div>
      ) : !invoices ? (
        <div className="skeleton" role="status">Loading invoices…</div>
      ) : invoices.length === 0 ? (
        <div className="empty">No invoices yet.</div>
      ) : (
        <div className="card">
          <table>
            <thead>
              <tr><th>Number</th><th>From</th><th>Issue date</th><th>Due date</th><th className="num">Total</th><th>Status</th><th></th></tr>
            </thead>
            <tbody>
              {invoices.map(inv => (
                <tr key={inv._id}>
                  <td data-label="Number"><Link to={`/client/invoices/${inv._id}`}>{inv.number}</Link></td>
                  <td data-label="From">{inv.freelancer?.name}</td>
                  <td data-label="Issue date">{formatDate(inv.issueDate)}</td>
                  <td data-label="Due date">
                    {formatDate(inv.dueDate)}{' '}
                    {inv.isOverdue && <span className="badge overdue">Overdue</span>}
                  </td>
                  <td data-label="Total" className="num">{formatMoney(inv.total, inv.currency)}</td>
                  <td data-label="Status"><StatusBadge status={inv.status} /></td>
                  <td data-label="Actions"><Link to={`/client/invoices/${inv._id}`}>{['SENT', 'PARTIALLY_PAID'].includes(inv.status) ? 'View & pay' : 'View'}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* Keep pagination mounted while another page of the same filter
          loads, so a focused Prev/Next button keeps keyboard focus. A
          filter change clears it above and an error hides it, so a previous
          filter's page count is never shown while loading or after failing. */}
      {!error && pagination?.view === view && pagination.pages > 1 && (
        <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', marginTop: '1rem' }}>
          <button className="secondary" disabled={page <= 1} onClick={() => setPage(p => p - 1)}>← Prev</button>
          <span className="muted">Page {page} of {pagination.pages}</span>
          <button className="secondary" disabled={page >= pagination.pages} onClick={() => setPage(p => p + 1)}>Next →</button>
        </div>
      )}
    </div>
  );
}