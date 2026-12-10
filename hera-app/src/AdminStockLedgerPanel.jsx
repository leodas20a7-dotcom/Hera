import React, { useMemo, useRef, useState } from 'react';
import html2pdf from 'html2pdf.js';
import { PaginationBar, paginateList } from './PaginationBar';

const LEDGER_ROWS_PER_PAGE = 24;
const A4_WIDTH_PX = 794;
const A4_PAGE_HEIGHT_PX = 1050; // ~263mm height (safely within 285mm A4 printable area)

const MONTHS = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5,
  jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11
};

const toIsoDate = (dateStr) => {
  if (!dateStr) return '';
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const m = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[-/\s](\d{2,4})$/);
  if (m) {
    const day = m[1].padStart(2, '0');
    const mon = MONTHS[m[2].toLowerCase()];
    const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
    if (mon !== undefined) {
      return `${yr}-${String(mon + 1).padStart(2, '0')}-${day}`;
    }
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return '';
};

const csvEscape = (val) => {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
};

export function AdminStockLedgerPanel({ stocks, inwardRequests, challanHistory, logistics, onEditRow, trashCount = 0, onOpenTrash }) {
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [movementFilter, setMovementFilter] = useState('ALL'); // 'ALL' | 'IN' | 'OUT'
  const [productFilter, setProductFilter] = useState('ALL');
  const [searchText, setSearchText] = useState('');
  const [viewMode, setViewMode] = useState('detailed'); // 'detailed' | 'closing'
  const [hideZeroStock, setHideZeroStock] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [isPdfDownloading, setIsPdfDownloading] = useState(false);
  const pdfSheetRef = useRef(null);

  const allLedgerRows = useMemo(() => {
    const rows = [];
    const defaultUnit = logistics?.id === 'kern' ? 'BOX' : 'BAGS';

    (inwardRequests || []).forEach((req, idx) => {
      if (req.status === 'PENDING' || req.status === 'REJECTED') return;
      const qty = Number(req.qty) || 0;
      rows.push({
        id: `inw-${req.id || idx}`,
        txDate: req.expectedDate || '',
        isoDate: toIsoDate(req.expectedDate),
        movement: 'IN',
        movementGroup: 'IN',
        grnNo: req.grnNo || '',
        voucherNo: req.inwardNo || '',
        party: req.clientName || '',
        product: req.product || '',
        brand: req.brand || '',
        variety: req.variety || '',
        lotNo: req.docNo || '',
        rateType: logistics?.id === 'kern' ? 'Weekly' : 'Daily',
        unit: req.unit || defaultUnit,
        subUom: req.subUom || (String(req.remarks || '').match(/SubUOM:\s*([^|]+)/i)?.[1]?.trim() || ''),
        inQty: qty,
        outQty: 0,
        sourceType: 'inward',
        sourceRecord: req
      });
    });

    (stocks || []).forEach((s, idx) => {
      const qty = Number(s.qty) || 0;
      rows.push({
        id: `stk-${s.id || idx}`,
        txDate: s.inDate || '',
        isoDate: toIsoDate(s.inDate),
        movement: 'IN (STOCK)',
        movementGroup: 'IN',
        grnNo: s.grnNo || '',
        voucherNo: s.docNo || '',
        party: s.clientName || '',
        product: s.product || '',
        brand: s.brand || '',
        variety: s.variety || '',
        lotNo: s.lotNo || '',
        rateType: s.rateType || (logistics?.id === 'kern' ? 'Weekly' : 'Daily'),
        unit: s.unit || defaultUnit,
        subUom: s.subUom || '',
        inQty: qty,
        outQty: 0,
        sourceType: 'stock',
        sourceRecord: s
      });
    });

    const cleanDash = (val) => (val && val !== '—' ? val : '');

    (challanHistory || []).forEach((note, nIdx) => {
      const items = note.items && note.items.length > 0
        ? note.items
        : [{ product: 'Dispatch', selectedQty: note.totalQty || 0, unit: defaultUnit }];
      items.forEach((it, iIdx) => {
        const qty = Number(it.selectedQty ?? it.dispatchedQty ?? note.totalQty) || 0;
        rows.push({
          id: `out-${note.id || nIdx}-${iIdx}`,
          txDate: note.dcDate || '',
          isoDate: toIsoDate(note.dcDate),
          movement: 'OUT',
          movementGroup: 'OUT',
          grnNo: cleanDash(it.grnNo),
          voucherNo: note.dcNo || '',
          party: note.customerName || '',
          product: it.product || '',
          brand: cleanDash(it.brand),
          variety: cleanDash(it.variety),
          lotNo: cleanDash(it.lotNo),
          rateType: it.rateType || '',
          unit: it.unit || defaultUnit,
          subUom: cleanDash(it.count),
          inQty: 0,
          outQty: qty,
          sourceType: 'delivery',
          sourceRecord: note
        });
      });
    });

    rows.sort((a, b) =>
      (a.isoDate || '9999-99-99').localeCompare(b.isoDate || '9999-99-99') ||
      a.movementGroup.localeCompare(b.movementGroup) ||
      (a.grnNo || '').localeCompare(b.grnNo || '') ||
      (a.voucherNo || '').localeCompare(b.voucherNo || '')
    );

    return rows;
  }, [stocks, inwardRequests, challanHistory, logistics?.id]);

  const productOptions = useMemo(() => {
    const set = new Set();
    allLedgerRows.forEach((r) => {
      if (r.product) set.add(r.product);
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [allLedgerRows]);

  const { filteredRows, totalIn, totalOut, netClosing } = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const matched = allLedgerRows.filter((r) => {
      if (fromDate && (!r.isoDate || r.isoDate < fromDate)) return false;
      if (toDate && (!r.isoDate || r.isoDate > toDate)) return false;
      if (movementFilter !== 'ALL' && r.movementGroup !== movementFilter) return false;
      if (productFilter !== 'ALL' && r.product !== productFilter) return false;
      if (q) {
        const hay = `${r.grnNo} ${r.voucherNo} ${r.party} ${r.product} ${r.brand} ${r.variety} ${r.lotNo} ${r.subUom}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    let running = 0;
    let inSum = 0;
    let outSum = 0;
    const withBalance = matched.map((r) => {
      inSum += r.inQty;
      outSum += r.outQty;
      running += r.inQty - r.outQty;
      return { ...r, runningBalance: running };
    });

    return {
      filteredRows: withBalance,
      totalIn: inSum,
      totalOut: outSum,
      netClosing: inSum - outSum
    };
  }, [allLedgerRows, fromDate, toDate, movementFilter, productFilter, searchText]);

  const closingSummaryRows = useMemo(() => {
    const map = new Map();
    filteredRows.forEach((r) => {
      const key = r.product || 'UNKNOWN';
      if (!map.has(key)) {
        map.set(key, {
          product: key,
          brand: r.brand || '',
          unit: r.unit || (logistics?.id === 'kern' ? 'BOX' : 'BAGS'),
          inQty: 0,
          outQty: 0,
          closingQty: 0
        });
      }
      const entry = map.get(key);
      if (!entry.brand && r.brand) entry.brand = r.brand;
      entry.inQty += r.inQty;
      entry.outQty += r.outQty;
      entry.closingQty = entry.inQty - entry.outQty;
    });
    const list = Array.from(map.values()).sort((a, b) => a.product.localeCompare(b.product));
    return hideZeroStock ? list.filter((row) => row.closingQty !== 0) : list;
  }, [filteredRows, hideZeroStock, logistics?.id]);

  const { detailedClosingRows, detailedClosingTotal } = useMemo(() => {
    const queuesByProduct = new Map();
    const outByProduct = new Map();

    allLedgerRows.forEach((r) => {
      if (toDate && (!r.isoDate || r.isoDate > toDate)) return;
      const prodKey = r.product || 'UNKNOWN';
      if (r.movementGroup === 'IN') {
        if (!queuesByProduct.has(prodKey)) queuesByProduct.set(prodKey, []);
        queuesByProduct.get(prodKey).push({ ...r, remainingQty: r.inQty });
      } else {
        outByProduct.set(prodKey, (outByProduct.get(prodKey) || 0) + r.outQty);
      }
    });

    const batches = [];
    queuesByProduct.forEach((queue, prodKey) => {
      let toDeduct = outByProduct.get(prodKey) || 0;
      queue.forEach((batch) => {
        if (toDeduct > 0) {
          const used = Math.min(batch.remainingQty, toDeduct);
          batch.remainingQty -= used;
          toDeduct -= used;
        }
        batches.push(batch);
      });
    });

    const q = searchText.trim().toLowerCase();
    const filteredBatches = batches.filter((b) => {
      if (fromDate && (!b.isoDate || b.isoDate < fromDate)) return false;
      if (hideZeroStock && b.remainingQty <= 0) return false;
      if (productFilter !== 'ALL' && b.product !== productFilter) return false;
      if (q) {
        const hay = `${b.grnNo} ${b.voucherNo} ${b.party} ${b.product} ${b.brand} ${b.variety} ${b.lotNo} ${b.subUom}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    filteredBatches.sort((a, b) =>
      (a.grnNo || '').localeCompare(b.grnNo || '') ||
      (a.isoDate || '').localeCompare(b.isoDate || '') ||
      (a.product || '').localeCompare(b.product || '')
    );

    const total = filteredBatches.reduce((sum, b) => sum + b.remainingQty, 0);
    return { detailedClosingRows: filteredBatches, detailedClosingTotal: total };
  }, [allLedgerRows, fromDate, toDate, hideZeroStock, productFilter, searchText]);

  const activeList =
    viewMode === 'closing'
      ? closingSummaryRows
      : viewMode === 'closingDetail'
        ? detailedClosingRows
        : filteredRows;
  const activeRowCount = activeList.length;
  const { pagedItems: pagedActiveRows, safePage: safeLedgerPage } = paginateList(activeList, page, pageSize);

  const applyPreset = (from, to) => {
    setFromDate(from);
    setToDate(to);
  };

  const resetFilters = () => {
    setFromDate('');
    setToDate('');
    setMovementFilter('ALL');
    setProductFilter('ALL');
    setSearchText('');
  };

  const handleDownloadExcel = () => {
    const lines = [];
    if (viewMode === 'closing') {
      lines.push(['Product', 'Brand', 'UOM', 'In Qty', 'Out Qty', 'Closing Stock'].map(csvEscape).join(','));
      closingSummaryRows.forEach((r) => {
        lines.push([r.product, r.brand, r.unit, r.inQty, r.outQty, r.closingQty].map(csvEscape).join(','));
      });
      lines.push(['TOTAL', `${closingSummaryRows.length} products`, '', totalIn, totalOut, netClosing].map(csvEscape).join(','));
    } else if (viewMode === 'closingDetail') {
      lines.push([
        'GRN Date', 'GRN No', 'Product', 'Brand', 'Variety',
        'Lot No', 'Rate Type', 'UOM', 'Sub UOM', 'Original In Qty', 'Closing Qty'
      ].map(csvEscape).join(','));
      detailedClosingRows.forEach((b) => {
        lines.push([
          b.txDate, b.grnNo, b.product, b.brand, b.variety,
          b.lotNo, b.rateType, b.unit, b.subUom, b.inQty, b.remainingQty
        ].map(csvEscape).join(','));
      });
      lines.push(['TOTAL', `${detailedClosingRows.length} batches`, '', '', '', '', '', '', '', '', detailedClosingTotal].map(csvEscape).join(','));
    } else {
      const headers = [
        'Date', 'Movement', 'GRN No', 'Voucher / DC No', 'Party',
        'Product', 'Brand', 'Variety', 'Lot No', 'Rate Type',
        'UOM', 'Sub UOM', 'In Qty', 'Out Qty', 'Running Closing Qty'
      ];
      lines.push(headers.map(csvEscape).join(','));

      filteredRows.forEach((r) => {
        lines.push([
          r.txDate,
          r.movement,
          r.grnNo,
          r.voucherNo,
          r.party,
          r.product,
          r.brand,
          r.variety,
          r.lotNo,
          r.rateType,
          r.unit,
          r.subUom,
          r.inQty || '',
          r.outQty || '',
          r.runningBalance
        ].map(csvEscape).join(','));
      });

      lines.push([
        'TOTAL', '', '', '', `${filteredRows.length} records`,
        '', '', '', '', '', '', '',
        totalIn, totalOut, netClosing
      ].map(csvEscape).join(','));
    }

    const csvContent = '\uFEFF' + lines.join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const rangeTag = toDate ? `upto_${toDate}` : 'all';
    const typeTag =
      viewMode === 'closing'
        ? 'Closing_Summary'
        : viewMode === 'closingDetail'
          ? 'Closing_Stock_Detail'
          : 'Stock_Ledger';
    link.href = url;
    link.download = `${logistics?.pdfPrefix || 'Hera'}_${typeTag}_${rangeTag}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const buildGroupedPdfGroups = (rows, { mode }) => {
    const groups = [];
    let currentGroup = null;

    const flushGroup = () => {
      if (!currentGroup) return;
      const groupRows = [
        {
          type: 'groupHeader',
          id: `hdr-${currentGroup.key}`,
          docNo: currentGroup.docNo,
          txDate: currentGroup.txDate
        },
        ...currentGroup.items.map((item) => ({ type: 'item', ...item })),
        {
          type: 'subtotal',
          id: `sub-${currentGroup.key}`,
          inSum: currentGroup.inSum,
          outSum: currentGroup.outSum,
          closing: mode === 'closingDetail' ? currentGroup.closingSum : currentGroup.lastClosing
        }
      ];
      groups.push(groupRows);
      currentGroup = null;
    };

    rows.forEach((r, idx) => {
      const docNo = r.grnNo || r.voucherNo || '—';
      const baseKey =
        mode === 'closingDetail'
          ? `${docNo}|${r.txDate || ''}`
          : `${docNo}|${r.movementGroup}|${r.txDate || ''}`;
      if (!currentGroup || currentGroup.baseKey !== baseKey) {
        flushGroup();
        currentGroup = {
          baseKey,
          key: `${baseKey}-${idx}`,
          docNo,
          txDate: r.txDate || '',
          items: [],
          inSum: 0,
          outSum: 0,
          closingSum: 0,
          lastClosing: r.runningBalance ?? 0
        };
      }
      currentGroup.items.push(r);
      currentGroup.inSum += r.inQty || 0;
      currentGroup.outSum += r.outQty || 0;
      currentGroup.closingSum += r.remainingQty || 0;
      currentGroup.lastClosing = r.runningBalance ?? 0;
    });
    flushGroup();
    return groups;
  };

  const paginateGroups = (groups, maxRowsPerPage) => {
    if (groups.length === 0) return [[]];
    const pages = [];
    let currentPage = [];
    groups.forEach((groupRows) => {
      if (currentPage.length > 0 && currentPage.length + groupRows.length > maxRowsPerPage) {
        pages.push(currentPage);
        currentPage = [];
      }
      if (groupRows.length <= maxRowsPerPage) {
        currentPage.push(...groupRows);
      } else {
        for (let i = 0; i < groupRows.length; i += maxRowsPerPage) {
          const slice = groupRows.slice(i, i + maxRowsPerPage);
          if (currentPage.length > 0) {
            pages.push(currentPage);
            currentPage = [];
          }
          currentPage.push(...slice);
        }
      }
    });
    if (currentPage.length > 0) pages.push(currentPage);
    return pages;
  };

  const groupedMovementPdfGroups = useMemo(
    () => buildGroupedPdfGroups(filteredRows, { mode: 'detailed' }),
    [filteredRows]
  );

  const groupedClosingDetailPdfGroups = useMemo(
    () => buildGroupedPdfGroups(detailedClosingRows, { mode: 'closingDetail' }),
    [detailedClosingRows]
  );

  const pdfPages = useMemo(() => {
    if (viewMode === 'closing') {
      if (closingSummaryRows.length === 0) return [[]];
      const chunks = [];
      for (let i = 0; i < closingSummaryRows.length; i += LEDGER_ROWS_PER_PAGE) {
        chunks.push(closingSummaryRows.slice(i, i + LEDGER_ROWS_PER_PAGE));
      }
      return chunks;
    }
    const groups = viewMode === 'closingDetail' ? groupedClosingDetailPdfGroups : groupedMovementPdfGroups;
    return paginateGroups(groups, 28);
  }, [viewMode, closingSummaryRows, groupedClosingDetailPdfGroups, groupedMovementPdfGroups]);

  const handleDownloadPdf = async () => {
    const element = pdfSheetRef.current;
    if (!element || activeRowCount === 0) return;
    setIsPdfDownloading(true);

    const rangeTag = toDate ? `upto_${toDate}` : 'all';
    const typeTag =
      viewMode === 'closing'
        ? 'Closing_Summary'
        : viewMode === 'closingDetail'
          ? 'Closing_Stock_Detail'
          : 'Stock_Ledger';
    const filename = `${logistics?.pdfPrefix || 'Hera'}_${typeTag}_${rangeTag}.pdf`;

    const opt = {
      margin: [6, 6, 6, 6],
      filename,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: {
        scale: 2,
        useCORS: true,
        letterRendering: true,
        backgroundColor: '#ffffff',
        width: A4_WIDTH_PX,
        windowWidth: A4_WIDTH_PX,
        scrollY: 0
      },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
    };

    try {
      const pageEls = Array.from(element.querySelectorAll('.ledger-pdf-page'));
      if (pageEls.length === 0) {
        setIsPdfDownloading(false);
        return;
      }
      const pdf = await html2pdf().set(opt).from(pageEls[0]).toPdf().get('pdf');
      for (let i = 1; i < pageEls.length; i++) {
        const img = await html2pdf().set(opt).from(pageEls[i]).toImg().get('img');
        pdf.addPage();
        const props = pdf.getImageProperties(img);
        const pdfWidth = 198;
        const pdfHeight = Math.min(285, (props.height * pdfWidth) / props.width);
        pdf.addImage(img, 'JPEG', 6, 6, pdfWidth, pdfHeight);
      }
      pdf.save(filename);
    } catch (err) {
      console.warn('Ledger PDF save error:', err);
    } finally {
      setIsPdfDownloading(false);
    }
  };

  const formatDisplayDate = (isoStr) => {
    const d = isoStr ? new Date(`${isoStr}T00:00:00`) : new Date();
    if (Number.isNaN(d.getTime())) return isoStr || '';
    return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-');
  };

  const periodLabel = fromDate || toDate
    ? `${fromDate || 'Start'} to ${toDate || 'Latest'}`
    : 'All Dates';
  const asOnDateLabel = formatDisplayDate(toDate);
  const partyDisplay = stocks?.[0]?.clientName || 'LORDS AND KINGS ENTERPRISES';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
      {/* Filters & Excel Export Card */}
      <div
        style={{
          background: '#FFFFFF',
          border: '1px solid #E2E8F0',
          borderRadius: '14px',
          padding: '14px',
          boxShadow: '0 2px 8px rgba(15,23,42,0.04)'
        }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            marginBottom: '12px'
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
            <span style={{ fontSize: '0.76rem', fontWeight: '700', color: '#475569', marginRight: '4px' }}>
              Quick Range:
            </span>
            {[
              { label: 'All', from: '', to: '' },
              { label: 'Up to 31-Oct', from: '', to: '2026-10-31' },
              { label: 'Sep 2026', from: '2026-09-01', to: '2026-09-30' },
              { label: 'Oct 2026', from: '2026-10-01', to: '2026-10-31' },
              { label: 'Nov 2026', from: '2026-11-01', to: '2026-11-30' }
            ].map((p) => {
              const isActive = fromDate === p.from && toDate === p.to;
              return (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => applyPreset(p.from, p.to)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: '999px',
                    border: isActive ? '1px solid #0F766E' : '1px solid #CBD5E1',
                    background: isActive ? '#0F766E' : '#F8FAFC',
                    color: isActive ? '#FFFFFF' : '#334155',
                    fontSize: '0.74rem',
                    fontWeight: '700',
                    cursor: 'pointer'
                  }}
                >
                  {p.label}
                </button>
              );
            })}
          </div>

          <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={resetFilters}
              style={{
                padding: '7px 12px',
                borderRadius: '9px',
                border: '1px solid #CBD5E1',
                background: '#FFFFFF',
                color: '#475569',
                fontSize: '0.78rem',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              Reset
            </button>
            {onOpenTrash && (
              <button
                type="button"
                onClick={onOpenTrash}
                style={{
                  padding: '7px 12px',
                  borderRadius: '9px',
                  border: trashCount > 0 ? '1px solid #FECACA' : '1px solid #CBD5E1',
                  background: trashCount > 0 ? '#FEF2F2' : '#FFFFFF',
                  color: trashCount > 0 ? '#B91C1C' : '#475569',
                  fontSize: '0.78rem',
                  fontWeight: '700',
                  cursor: 'pointer'
                }}
              >
                🗑️ Trash ({trashCount})
              </button>
            )}
            <button
              type="button"
              className="doc-download-btn"
              onClick={handleDownloadPdf}
              disabled={activeRowCount === 0 || isPdfDownloading}
              style={{ margin: 0, padding: '8px 14px', fontSize: '0.8rem', borderRadius: '9px', background: '#1E293B' }}
            >
              {isPdfDownloading ? '⏳ Generating...' : '📄 Download PDF'}
            </button>
            <button
              type="button"
              className="doc-download-btn"
              onClick={handleDownloadExcel}
              disabled={activeRowCount === 0}
              style={{ margin: 0, padding: '8px 14px', fontSize: '0.8rem', borderRadius: '9px' }}
            >
              📥 Download Excel ({activeRowCount})
            </button>
          </div>
        </div>

        {/* View Mode Switcher: Detailed Movements vs Closing Stock Only */}
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: '10px',
            marginBottom: '12px',
            paddingBottom: '10px',
            borderBottom: '1px solid #F1F5F9'
          }}
        >
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => setViewMode('detailed')}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: viewMode === 'detailed' ? '1.5px solid #0F172A' : '1px solid #CBD5E1',
                background: viewMode === 'detailed' ? '#0F172A' : '#F8FAFC',
                color: viewMode === 'detailed' ? '#FFFFFF' : '#334155',
                fontSize: '0.78rem',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              📋 Detailed Movements ({filteredRows.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('closing')}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: viewMode === 'closing' ? '1.5px solid #0F766E' : '1px solid #CBD5E1',
                background: viewMode === 'closing' ? '#0F766E' : '#F8FAFC',
                color: viewMode === 'closing' ? '#FFFFFF' : '#334155',
                fontSize: '0.78rem',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              📦 Closing Summary ({closingSummaryRows.length})
            </button>
            <button
              type="button"
              onClick={() => setViewMode('closingDetail')}
              style={{
                padding: '6px 12px',
                borderRadius: '8px',
                border: viewMode === 'closingDetail' ? '1.5px solid #B91C1C' : '1px solid #CBD5E1',
                background: viewMode === 'closingDetail' ? '#B91C1C' : '#F8FAFC',
                color: viewMode === 'closingDetail' ? '#FFFFFF' : '#334155',
                fontSize: '0.78rem',
                fontWeight: '700',
                cursor: 'pointer'
              }}
            >
              📑 Closing Stock Detail ({detailedClosingRows.length})
            </button>
          </div>

          {(viewMode === 'closing' || viewMode === 'closingDetail') && (
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', fontWeight: '700', color: '#334155', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={hideZeroStock}
                onChange={(e) => setHideZeroStock(e.target.checked)}
              />
              Hide Zero Stock (0)
            </label>
          )}
        </div>

        {/* Filter Inputs */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
            gap: '10px'
          }}
        >
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: '700', color: '#64748B', marginBottom: '4px' }}>
              From Date
            </label>
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.target.value)}
              style={{ width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.82rem' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: '700', color: '#64748B', marginBottom: '4px' }}>
              To Date
            </label>
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.target.value)}
              style={{ width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.82rem' }}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: '700', color: '#64748B', marginBottom: '4px' }}>
              Movement
            </label>
            <select
              value={movementFilter}
              onChange={(e) => setMovementFilter(e.target.value)}
              style={{ width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.82rem', background: '#FFF' }}
            >
              <option value="ALL">All (In &amp; Out)</option>
              <option value="IN">Inward Only</option>
              <option value="OUT">Outward Only</option>
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: '700', color: '#64748B', marginBottom: '4px' }}>
              Product
            </label>
            <select
              value={productFilter}
              onChange={(e) => setProductFilter(e.target.value)}
              style={{ width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.82rem', background: '#FFF' }}
            >
              <option value="ALL">All Products</option>
              {productOptions.map((p) => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: '700', color: '#64748B', marginBottom: '4px' }}>
              Search GRN / DC / Party / Lot
            </label>
            <input
              type="text"
              placeholder="e.g. 2188, LKE-F, QUACHA..."
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
              style={{ width: '100%', padding: '7px 9px', borderRadius: '8px', border: '1px solid #CBD5E1', fontSize: '0.82rem' }}
            />
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
            gap: '8px',
            marginTop: '12px',
            paddingTop: '12px',
            borderTop: '1px solid #F1F5F9'
          }}
        >
          <div style={{ background: '#F8FAFC', borderRadius: '10px', padding: '8px 12px', border: '1px solid #E2E8F0' }}>
            <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#64748B', textTransform: 'uppercase' }}>Records</div>
            <div style={{ fontSize: '1.05rem', fontWeight: '800', color: '#0F172A' }}>{filteredRows.length.toLocaleString('en-IN')}</div>
          </div>
          <div style={{ background: '#ECFDF5', borderRadius: '10px', padding: '8px 12px', border: '1px solid #A7F3D0' }}>
            <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#047857', textTransform: 'uppercase' }}>Total Inward</div>
            <div style={{ fontSize: '1.05rem', fontWeight: '800', color: '#047857' }}>{totalIn.toLocaleString('en-IN')}</div>
          </div>
          <div style={{ background: '#FEF2F2', borderRadius: '10px', padding: '8px 12px', border: '1px solid #FECACA' }}>
            <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#B91C1C', textTransform: 'uppercase' }}>Total Outward</div>
            <div style={{ fontSize: '1.05rem', fontWeight: '800', color: '#B91C1C' }}>{totalOut.toLocaleString('en-IN')}</div>
          </div>
          <div style={{ background: '#F0FDFA', borderRadius: '10px', padding: '8px 12px', border: '1px solid #99F6E4' }}>
            <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#0F766E', textTransform: 'uppercase' }}>Closing (In − Out)</div>
            <div style={{ fontSize: '1.05rem', fontWeight: '800', color: '#0F766E' }}>{netClosing.toLocaleString('en-IN')}</div>
          </div>
        </div>
      </div>

      {/* Ledger Results */}
      <div className="table-card" style={{ padding: '12px' }}>
        {activeRowCount === 0 ? (
          <div className="empty-cart-card" style={{ margin: '12px 0' }}>
            <div className="empty-icon">📑</div>
            <h3>No Matching Records</h3>
            <p>Adjust your date range or filters to view stock movement.</p>
          </div>
        ) : viewMode === 'closingDetail' ? (
          <>
            <div className="stocks-desktop-table" style={{ overflowX: 'auto' }}>
              <table className="stocks-table" style={{ fontSize: '0.8rem' }}>
                <thead>
                  <tr>
                    <th>GRN Date</th>
                    <th>GRN No.</th>
                    <th>Product</th>
                    <th>Brand / Variety</th>
                    <th>Lot / Sub UOM</th>
                    <th>Rate / UOM</th>
                    <th style={{ textAlign: 'right' }}>In Qty</th>
                    <th style={{ textAlign: 'right' }}>Closing Qty</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedActiveRows.map((b) => (
                    <tr key={b.id}>
                      <td className="indate-cell">{b.txDate}</td>
                      <td>
                        {onEditRow && b.sourceRecord ? (
                          <button
                            type="button"
                            onClick={() => onEditRow(b)}
                            title="Click to edit record"
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              font: 'inherit',
                              fontWeight: '700',
                              color: 'inherit',
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            {b.grnNo || '—'}
                          </button>
                        ) : (
                          <strong>{b.grnNo || '—'}</strong>
                        )}
                      </td>
                      <td><strong>{b.product}</strong></td>
                      <td>
                        <div>{b.brand || '—'}</div>
                        {b.variety && <div className="grn-sub">{b.variety}</div>}
                      </td>
                      <td>
                        <div>{b.lotNo || '—'}</div>
                        {b.subUom && <div className="grn-sub">{b.subUom}</div>}
                      </td>
                      <td>{b.rateType} • {b.unit}</td>
                      <td style={{ textAlign: 'right', color: '#64748B' }}>
                        {b.inQty.toLocaleString('en-IN')}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '800', color: '#0F766E' }}>
                        {b.remainingQty.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="stocks-mobile-cards">
              {pagedActiveRows.map((b) => (
                <div key={b.id} className="mobile-stock-card" style={{ padding: '10px 12px' }}>
                  <div className="mobile-card-header" style={{ marginBottom: '4px' }}>
                    {onEditRow && b.sourceRecord ? (
                      <button
                        type="button"
                        className="mobile-grn"
                        onClick={() => onEditRow(b)}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: 0,
                          color: 'inherit',
                          cursor: 'pointer'
                        }}
                      >
                        {b.grnNo || '—'}
                      </button>
                    ) : (
                      <span className="mobile-grn">{b.grnNo || '—'}</span>
                    )}
                    <span className="mobile-date">{b.txDate}</span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.86rem', fontWeight: '800', color: '#0F172A' }}>{b.product}</span>
                    <span style={{ fontSize: '0.94rem', fontWeight: '900', color: '#0F766E' }}>
                      {b.remainingQty.toLocaleString('en-IN')} {b.unit}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.73rem', color: '#64748B', marginTop: '2px' }}>
                    {[b.brand, b.variety, b.lotNo ? `Lot ${b.lotNo}` : '', b.subUom].filter(Boolean).join(' • ')} (In: {b.inQty.toLocaleString('en-IN')})
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : viewMode === 'closing' ? (
          <>
            <div className="stocks-desktop-table" style={{ overflowX: 'auto' }}>
              <table className="stocks-table" style={{ fontSize: '0.84rem' }}>
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>Brand</th>
                    <th>UOM</th>
                    <th style={{ textAlign: 'right' }}>Total Inward</th>
                    <th style={{ textAlign: 'right' }}>Total Outward</th>
                    <th style={{ textAlign: 'right' }}>Closing Stock</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedActiveRows.map((r) => (
                    <tr key={r.product}>
                      <td><strong>{r.product}</strong></td>
                      <td>{r.brand || '—'}</td>
                      <td>{r.unit}</td>
                      <td style={{ textAlign: 'right', fontWeight: '700', color: '#047857' }}>
                        {r.inQty.toLocaleString('en-IN')}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '700', color: '#B91C1C' }}>
                        {r.outQty.toLocaleString('en-IN')}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '800', color: '#0F766E' }}>
                        {r.closingQty.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="stocks-mobile-cards">
              {pagedActiveRows.map((r) => (
                <div key={r.product} className="mobile-stock-card" style={{ padding: '10px 12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                    <span style={{ fontSize: '0.88rem', fontWeight: '800', color: '#0F172A' }}>{r.product}</span>
                    <span style={{ fontSize: '0.95rem', fontWeight: '900', color: '#0F766E' }}>
                      {r.closingQty.toLocaleString('en-IN')} {r.unit}
                    </span>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', color: '#64748B', fontWeight: '600' }}>
                    <span>In: <strong style={{ color: '#047857' }}>{r.inQty.toLocaleString('en-IN')}</strong></span>
                    <span>Out: <strong style={{ color: '#B91C1C' }}>{r.outQty.toLocaleString('en-IN')}</strong></span>
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="stocks-desktop-table" style={{ overflowX: 'auto' }}>
              <table className="stocks-table" style={{ fontSize: '0.8rem' }}>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>GRN / DC No.</th>
                    <th>Party</th>
                    <th>Product</th>
                    <th>Brand / Variety</th>
                    <th>Lot / Sub UOM</th>
                    <th style={{ textAlign: 'right' }}>In Qty</th>
                    <th style={{ textAlign: 'right' }}>Out Qty</th>
                    <th style={{ textAlign: 'right' }}>Closing</th>
                  </tr>
                </thead>
                <tbody>
                  {pagedActiveRows.map((r) => (
                    <tr key={r.id}>
                      <td className="indate-cell">{r.txDate}</td>
                      <td>
                        <span
                          style={{
                            padding: '2px 7px',
                            borderRadius: '6px',
                            fontSize: '0.7rem',
                            fontWeight: '700',
                            background: r.movementGroup === 'IN' ? '#DCFCE7' : '#FEE2E2',
                            color: r.movementGroup === 'IN' ? '#166534' : '#991B1B'
                          }}
                        >
                          {r.movement}
                        </span>
                      </td>
                      <td>
                        {onEditRow && r.sourceRecord ? (
                          <button
                            type="button"
                            onClick={() => onEditRow(r)}
                            title="Click to edit record"
                            style={{
                              background: 'none',
                              border: 'none',
                              padding: 0,
                              font: 'inherit',
                              fontWeight: '700',
                              color: 'inherit',
                              cursor: 'pointer',
                              textAlign: 'left'
                            }}
                          >
                            {r.grnNo || r.voucherNo || '—'}
                          </button>
                        ) : (
                          <div style={{ fontWeight: '700' }}>{r.grnNo || r.voucherNo || '—'}</div>
                        )}
                        {r.grnNo && r.voucherNo && <div className="grn-sub">{r.voucherNo}</div>}
                      </td>
                      <td>{r.party || '—'}</td>
                      <td><strong>{r.product}</strong></td>
                      <td>
                        <div>{r.brand || '—'}</div>
                        {r.variety && <div className="grn-sub">{r.variety}</div>}
                      </td>
                      <td>
                        <div>{r.lotNo || '—'}</div>
                        {r.subUom && <div className="grn-sub">{r.subUom}</div>}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '700', color: '#047857' }}>
                        {r.inQty ? r.inQty.toLocaleString('en-IN') : '—'}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '700', color: '#B91C1C' }}>
                        {r.outQty ? r.outQty.toLocaleString('en-IN') : '—'}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '800', color: '#0F172A' }}>
                        {r.runningBalance.toLocaleString('en-IN')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="stocks-mobile-cards">
              {pagedActiveRows.map((r) => (
                <div key={r.id} className="mobile-stock-card" style={{ padding: '10px 12px' }}>
                  <div className="mobile-card-header" style={{ marginBottom: '6px' }}>
                    <div>
                      {onEditRow && r.sourceRecord ? (
                        <button
                          type="button"
                          className="mobile-grn"
                          onClick={() => onEditRow(r)}
                          style={{
                            background: 'none',
                            border: 'none',
                            padding: 0,
                            color: 'inherit',
                            cursor: 'pointer'
                          }}
                        >
                          {r.grnNo || r.voucherNo || '—'}
                        </button>
                      ) : (
                        <span className="mobile-grn">{r.grnNo || r.voucherNo || '—'}</span>
                      )}
                      <span className="mobile-date" style={{ marginLeft: '8px' }}>{r.txDate}</span>
                    </div>
                    <span
                      style={{
                        padding: '2px 8px',
                        borderRadius: '6px',
                        fontSize: '0.68rem',
                        fontWeight: '800',
                        background: r.movementGroup === 'IN' ? '#DCFCE7' : '#FEE2E2',
                        color: r.movementGroup === 'IN' ? '#166534' : '#991B1B'
                      }}
                    >
                      {r.movement}
                    </span>
                  </div>
                  <div style={{ fontSize: '0.84rem', fontWeight: '800', color: '#0F172A' }}>{r.product}</div>
                  <div style={{ fontSize: '0.73rem', color: '#64748B', marginBottom: '6px' }}>
                    {r.party || '—'}{r.lotNo ? ` • Lot ${r.lotNo}` : ''}{r.subUom ? ` • ${r.subUom}` : ''}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', fontWeight: '700' }}>
                    <span style={{ color: r.movementGroup === 'IN' ? '#047857' : '#B91C1C' }}>
                      {r.movementGroup === 'IN' ? `+${r.inQty.toLocaleString('en-IN')} IN` : `−${r.outQty.toLocaleString('en-IN')} OUT`} {r.unit}
                    </span>
                    <span style={{ color: '#0F172A' }}>Bal: {r.runningBalance.toLocaleString('en-IN')}</span>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
        <PaginationBar
          totalItems={activeRowCount}
          page={safeLedgerPage}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </div>

      {/* Off-screen Official Stock Summary Style PDF Sheet */}
      <div style={{ position: 'fixed', left: '-9999px', top: 0, width: `${A4_WIDTH_PX}px`, pointerEvents: 'none' }}>
        <div ref={pdfSheetRef} style={{ background: '#ffffff', width: `${A4_WIDTH_PX}px` }}>
          {pdfPages.map((pageRows, pageIdx) => {
            const isLastPage = pageIdx === pdfPages.length - 1;
            return (
              <div
                key={pageIdx}
                className="ledger-pdf-page"
                style={{
                  background: '#ffffff',
                  color: '#000000',
                  fontFamily: 'Arial, Helvetica, sans-serif',
                  height: `${A4_PAGE_HEIGHT_PX}px`,
                  boxSizing: 'border-box',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  overflow: 'hidden'
                }}
              >
                  <div
                    style={{
                      background: '#ffffff',
                      padding: '10px 12px',
                      border: '1.5px solid #1e293b',
                      borderRadius: '4px'
                    }}
                  >
                    {/* Header matching Stock Summary style */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'flex-start',
                        gap: '24px',
                        paddingBottom: '6px'
                      }}
                    >
                      <div style={{ flex: '0 0 auto' }}>
                        <img
                          src={logistics?.logo}
                          alt={logistics?.legalName || 'Logistics'}
                          style={{ width: '140px', height: 'auto', display: 'block' }}
                        />
                      </div>
                      <div style={{ flex: '0 1 56%', marginLeft: 'auto', fontSize: '0.70rem', lineHeight: '1.35', color: '#000000' }}>
                        <div style={{ fontWeight: '800', fontSize: '0.84rem', marginBottom: '2px' }}>
                          {logistics?.legalName}
                        </div>
                        {(logistics?.addressLines || [logistics?.address]).filter(Boolean).map((line, idx) => (
                          <div key={idx} style={{ fontWeight: '600' }}>{line}</div>
                        ))}
                        {logistics?.phone && <div style={{ fontWeight: '700' }}>Contact : {logistics.phone}</div>}
                        {logistics?.gstNo && <div style={{ fontWeight: '700' }}>GSTIN : {logistics.gstNo}</div>}
                        {logistics?.email && <div style={{ fontWeight: '700' }}>E-Mail : {logistics.email}</div>}
                        {logistics?.website && <div style={{ fontWeight: '700' }}>Website : {logistics.website}</div>}
                      </div>
                    </div>

                    {/* Title Bar */}
                    <div
                      style={{
                        background: '#C9CDD3',
                        textAlign: 'center',
                        fontWeight: '800',
                        fontSize: '0.82rem',
                        letterSpacing: '0.4px',
                        padding: '3.5px 8px',
                        marginTop: '4px',
                        marginBottom: '5px',
                        color: '#000000'
                      }}
                    >
                      {viewMode === 'closing'
                        ? 'CLOSING STOCK SUMMARY'
                        : viewMode === 'closingDetail'
                          ? 'STOCK SUMMARY'
                          : 'STOCK MOVEMENT LEDGER'}
                    </div>

                    {/* Party & Period Strip */}
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        padding: '2px 4px 5px',
                        fontSize: '0.73rem',
                        fontWeight: '800',
                        gap: '12px'
                      }}
                    >
                      <div>
                        Party : &nbsp;&nbsp; {partyDisplay}
                        {productFilter !== 'ALL' && (
                          <span style={{ marginLeft: '12px', fontWeight: '700' }}>• Product : {productFilter}</span>
                        )}
                      </div>
                      <div>
                        {viewMode === 'closingDetail' || viewMode === 'closing' ? (
                          <>As On Date : &nbsp; {asOnDateLabel}</>
                        ) : (
                          <>Period : &nbsp; {periodLabel}</>
                        )}
                      </div>
                    </div>

                    {/* Table */}
                    {viewMode === 'closingDetail' ? (
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.67rem', color: '#000000' }}>
                        <thead>
                          <tr style={{ borderTop: '1.5px solid #000000', borderBottom: '1.5px solid #000000', background: '#FFFFFF' }}>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>ProductName</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>Brand</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>Variety</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>LotNo</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>RateType</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>UOM</th>
                            <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>SubUom</th>
                            <th style={{ textAlign: 'right', padding: '4px', fontWeight: '800' }}>ClosingQty</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pageRows.map((row, rIdx) => {
                            if (row.type === 'groupHeader') {
                              return (
                                <tr key={`${row.id}-${rIdx}`} style={{ background: '#E2E4E8' }}>
                                  <td
                                    colSpan={6}
                                    style={{ padding: '3.5px 4px', fontWeight: '800', fontSize: '0.68rem' }}
                                  >
                                    {row.docNo}
                                  </td>
                                  <td
                                    colSpan={2}
                                    style={{ padding: '3.5px 4px', fontWeight: '800', fontSize: '0.68rem', textAlign: 'right' }}
                                  >
                                    {row.txDate}
                                  </td>
                                </tr>
                              );
                            }

                            if (row.type === 'subtotal') {
                              return (
                                <tr key={`${row.id}-${rIdx}`}>
                                  <td
                                    colSpan={8}
                                    style={{
                                      padding: '3.5px 4px',
                                      textAlign: 'right',
                                      fontWeight: '800',
                                      borderTop: '1px solid #000000',
                                      borderBottom: '1.5px solid #000000',
                                      fontVariantNumeric: 'tabular-nums'
                                    }}
                                  >
                                    {row.closing.toLocaleString('en-IN')}
                                  </td>
                                </tr>
                              );
                            }

                            return (
                              <tr key={row.id} style={{ borderBottom: '1px dotted #94A3B8' }}>
                                <td style={{ padding: '3.5px 4px' }}>{row.product}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.brand || '—'}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.variety || '—'}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.lotNo || '—'}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.rateType || '—'}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.unit}</td>
                                <td style={{ padding: '3.5px 4px' }}>{row.subUom || '—'}</td>
                                <td style={{ padding: '3.5px 4px', textAlign: 'right', fontWeight: '700', fontVariantNumeric: 'tabular-nums' }}>
                                  {row.remainingQty.toLocaleString('en-IN')}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                        {isLastPage && (
                          <tfoot>
                            <tr style={{ borderTop: '2px double #000000', borderBottom: '1.5px solid #000000' }}>
                              <td colSpan={6}></td>
                              <td style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'left' }}>Total Qty</td>
                              <td style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {detailedClosingTotal.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    ) : viewMode === 'closing' ? (
                      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.72rem', color: '#000000' }}>
                        <thead>
                          <tr style={{ borderBottom: '1.5px solid #000000' }}>
                            <th style={{ textAlign: 'left', padding: '6px 4px', fontWeight: '800' }}>ProductName</th>
                            <th style={{ textAlign: 'left', padding: '6px 4px', fontWeight: '800' }}>Brand</th>
                            <th style={{ textAlign: 'left', padding: '6px 4px', fontWeight: '800' }}>UOM</th>
                            <th style={{ textAlign: 'right', padding: '6px 4px', fontWeight: '800' }}>In Qty</th>
                            <th style={{ textAlign: 'right', padding: '6px 4px', fontWeight: '800' }}>Out Qty</th>
                            <th style={{ textAlign: 'right', padding: '6px 4px', fontWeight: '800' }}>ClosingQty</th>
                          </tr>
                        </thead>
                        <tbody>
                          {pageRows.map((r) => (
                            <tr key={r.product} style={{ borderBottom: '1px dotted #94A3B8' }}>
                              <td style={{ padding: '5px 4px', fontWeight: '700' }}>{r.product}</td>
                              <td style={{ padding: '5px 4px' }}>{r.brand || '—'}</td>
                              <td style={{ padding: '5px 4px' }}>{r.unit}</td>
                              <td style={{ padding: '5px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {r.inQty.toLocaleString('en-IN')}
                              </td>
                              <td style={{ padding: '5px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {r.outQty.toLocaleString('en-IN')}
                              </td>
                              <td style={{ padding: '5px 4px', textAlign: 'right', fontWeight: '800', fontVariantNumeric: 'tabular-nums' }}>
                                {r.closingQty.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                        {isLastPage && (
                          <tfoot>
                            <tr style={{ borderTop: '2px double #000000', borderBottom: '1.5px solid #000000' }}>
                              <td colSpan={3} style={{ padding: '6px 4px', fontWeight: '800', textAlign: 'right' }}>
                                Total ({closingSummaryRows.length} Products)
                              </td>
                              <td style={{ padding: '6px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {totalIn.toLocaleString('en-IN')}
                              </td>
                              <td style={{ padding: '6px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {totalOut.toLocaleString('en-IN')}
                              </td>
                              <td style={{ padding: '6px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {netClosing.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          </tfoot>
                        )}
                      </table>
                    ) : (
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.67rem', color: '#000000' }}>
                      <thead>
                        <tr style={{ borderTop: '1.5px solid #000000', borderBottom: '1.5px solid #000000', background: '#FFFFFF' }}>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>ProductName</th>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>Brand</th>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>Variety</th>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>LotNo</th>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>UOM</th>
                          <th style={{ textAlign: 'left', padding: '4px', fontWeight: '800' }}>SubUom</th>
                          <th style={{ textAlign: 'right', padding: '4px', fontWeight: '800' }}>InQty</th>
                          <th style={{ textAlign: 'right', padding: '4px', fontWeight: '800' }}>OutQty</th>
                          <th style={{ textAlign: 'right', padding: '4px', fontWeight: '800' }}>Closing</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pageRows.map((row, rIdx) => {
                          if (row.type === 'groupHeader') {
                            return (
                              <tr key={`${row.id}-${rIdx}`} style={{ background: '#E2E4E8' }}>
                                <td
                                  colSpan={6}
                                  style={{ padding: '3.5px 4px', fontWeight: '800', fontSize: '0.68rem' }}
                                >
                                  {row.docNo}
                                </td>
                                <td
                                  colSpan={3}
                                  style={{ padding: '3.5px 4px', fontWeight: '800', fontSize: '0.68rem', textAlign: 'right' }}
                                >
                                  {row.txDate}
                                </td>
                              </tr>
                            );
                          }

                          if (row.type === 'subtotal') {
                            return (
                              <tr key={`${row.id}-${rIdx}`}>
                                <td
                                  colSpan={6}
                                  style={{
                                    padding: '3.5px 4px',
                                    borderTop: '1px solid #000000',
                                    borderBottom: '1.5px solid #000000'
                                  }}
                                ></td>
                                <td
                                  style={{
                                    padding: '3.5px 4px',
                                    textAlign: 'right',
                                    fontWeight: '800',
                                    borderTop: '1px solid #000000',
                                    borderBottom: '1.5px solid #000000',
                                    fontVariantNumeric: 'tabular-nums'
                                  }}
                                >
                                  {row.inSum ? row.inSum.toLocaleString('en-IN') : ''}
                                </td>
                                <td
                                  style={{
                                    padding: '3.5px 4px',
                                    textAlign: 'right',
                                    fontWeight: '800',
                                    borderTop: '1px solid #000000',
                                    borderBottom: '1.5px solid #000000',
                                    fontVariantNumeric: 'tabular-nums'
                                  }}
                                >
                                  {row.outSum ? row.outSum.toLocaleString('en-IN') : ''}
                                </td>
                                <td
                                  style={{
                                    padding: '3.5px 4px',
                                    textAlign: 'right',
                                    fontWeight: '800',
                                    borderTop: '1px solid #000000',
                                    borderBottom: '1.5px solid #000000',
                                    fontVariantNumeric: 'tabular-nums'
                                  }}
                                >
                                  {row.closing.toLocaleString('en-IN')}
                                </td>
                              </tr>
                            );
                          }

                          return (
                            <tr key={row.id} style={{ borderBottom: '1px dotted #94A3B8' }}>
                              <td style={{ padding: '3.5px 4px' }}>{row.product}</td>
                              <td style={{ padding: '3.5px 4px' }}>{row.brand || '—'}</td>
                              <td style={{ padding: '3.5px 4px' }}>{row.variety || '—'}</td>
                              <td style={{ padding: '3.5px 4px' }}>{row.lotNo || '—'}</td>
                              <td style={{ padding: '3.5px 4px' }}>{row.unit}</td>
                              <td style={{ padding: '3.5px 4px' }}>{row.subUom || '—'}</td>
                              <td style={{ padding: '3.5px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {row.inQty ? row.inQty.toLocaleString('en-IN') : ''}
                              </td>
                              <td style={{ padding: '3.5px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                                {row.outQty ? row.outQty.toLocaleString('en-IN') : ''}
                              </td>
                              <td style={{ padding: '3.5px 4px', textAlign: 'right', fontWeight: '700', fontVariantNumeric: 'tabular-nums' }}>
                                {row.runningBalance.toLocaleString('en-IN')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      {isLastPage && (
                        <tfoot>
                          <tr style={{ borderTop: '2px double #000000', borderBottom: '1.5px solid #000000' }}>
                            <td colSpan={6} style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'right' }}>
                              Total ({filteredRows.length} Records)
                            </td>
                            <td style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {totalIn.toLocaleString('en-IN')}
                            </td>
                            <td style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {totalOut.toLocaleString('en-IN')}
                            </td>
                            <td style={{ padding: '5px 4px', fontWeight: '800', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                              {netClosing.toLocaleString('en-IN')}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                    )}
                  </div>

                  {/* Page Footer */}
                  <div
                    style={{
                      textAlign: 'center',
                      fontSize: '0.70rem',
                      color: '#1e293b',
                      paddingTop: '6px',
                      borderTop: '1px dotted #475569',
                      marginTop: '8px'
                    }}
                  >
                    Page {pageIdx + 1} of {pdfPages.length}
                  </div>
                </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
