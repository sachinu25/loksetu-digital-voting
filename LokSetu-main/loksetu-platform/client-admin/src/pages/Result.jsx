'use client';

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { 
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Cell, LabelList,
  PieChart, Pie, Legend
} from 'recharts';
import { 
  Vote, Activity, MapPin, RefreshCw, Trophy, AlertCircle, ShieldCheck, Clock, Users, Home 
} from 'lucide-react';

import loksabhaMap from '../assets/maps/loksabha_map.svg?raw';
import vidhansabhaMap from '../assets/maps/vidhansabha_map.svg?raw';
import mcdMap from '../assets/maps/mcd_map.svg?raw';

const API = import.meta.env.VITE_API_URL || 'http://localhost:8080';

const GOV_COLORS = ['#FF9933', '#138808', '#0A3D62', '#f59e0b', '#dc2626', '#8b5cf6', '#06b6d4'];

const STORAGE_KEY = 'loksetu.selectedConstituency';
const TYPE_STORAGE_KEY = 'loksetu.selectedElectionType';
const PARTY_WHITELIST = ['AAP', 'BJP'];

const PARTY_COLORS = {
  BJP: '#F97316',
  AAP: '#3B82F6',
  INC: '#60A5FA',
  BJP_T: '#F59E0B',
  DEFAULT: '#64748B'
};

const MAPS_BY_TYPE = {
  'Lok Sabha': loksabhaMap,
  'Vidhan Sabha': vidhansabhaMap,
  MCD: mcdMap
};

const Result = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const params = useParams();
  const mapRef = useRef(null);
  const [electionType, setElectionType] = useState(() => {
    try {
      return localStorage.getItem(TYPE_STORAGE_KEY) || 'Vidhan Sabha';
    } catch {
      return 'Vidhan Sabha';
    }
  });
  const [data, setData] = useState([]);
  const [totalVotes, setTotalVotes] = useState(0);
  const [constituencies, setConstituencies] = useState([]);
  const [constituency, setConstituency] = useState(() => {
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY}.${electionType}`);
      if (saved) {
        const numeric = Number(saved);
        return Number.isNaN(numeric) ? saved : numeric;
      }
    } catch {
      // Ignore storage errors
    }
    return 1;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [pollInterval, setPollInterval] = useState(10);

  console.log('Selected:', constituency);

  const safeData = Array.isArray(data) ? data : [];
  const normalizeName = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
  const normalizeId = (value) => {
    if (typeof value !== 'string') return '';
    return value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  };
  const normalizeParty = (value) => (typeof value === 'string' ? value.toUpperCase() : '');
  const normalizeType = (value) => (typeof value === 'string' ? value.toLowerCase() : '');
  const leader = safeData.length > 0 && totalVotes > 0
    ? safeData.reduce((prev, current) => (prev?.votes > current?.votes) ? prev : current)
    : null;

  // Restore constituency from route params
  useEffect(() => {
    if (!params?.id) return;
    const numeric = Number(params.id);
    const nextValue = Number.isNaN(numeric) ? params.id : numeric;
    if (!nextValue) return;
    setConstituency(nextValue);
  }, [params?.id]);

  // Persist selection
  useEffect(() => {
    if (!constituency) return;
    try {
      localStorage.setItem(`${STORAGE_KEY}.${electionType}`, String(constituency));
    } catch {
      // Ignore storage errors
    }
  }, [constituency, electionType]);

  useEffect(() => {
    try {
      localStorage.setItem(TYPE_STORAGE_KEY, electionType);
    } catch {
      // Ignore storage errors
    }
  }, [electionType]);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(`${STORAGE_KEY}.${electionType}`);
      if (saved) {
        const numeric = Number(saved);
        setConstituency(Number.isNaN(numeric) ? saved : numeric);
        return;
      }
    } catch {
      // Ignore storage errors
    }
    setConstituency(1);
  }, [electionType]);

  // Fetch constituency list on mount
  useEffect(() => {
    const fetchConstituencies = async () => {
      try {
        const res = await fetch(`${API}/api/v1/results/?type=${encodeURIComponent(electionType)}`);
        if (!res.ok) return;
        const overall = await res.json();
        if (overall?.constituencies && Array.isArray(overall.constituencies) && overall.constituencies.length > 0) {
          const list = overall.constituencies.map((c) => ({
            id: c?.constituencyId,
            name: c?.constituency,
            state: c?.state,
            type: c?.type || c?.electionType || c?.scopeType || c?.scope_type
          })).filter((c) => c?.id);
          const filteredList = list.filter((c) => {
            if (!c?.type) return true;
            return normalizeType(c.type) === normalizeType(electionType);
          });
          setConstituencies(filteredList);
          const hasCurrent = list.some((item) => item?.id === constituency);
          if (!hasCurrent && list[0]?.id) setConstituency(list[0].id);
        }
      } catch {
        // Fallback if overall endpoint isn't ready
        setConstituencies([{ id: 1, name: 'Delhi', state: 'Delhi' }, { id: 2, name: 'Mumbai', state: 'Maharashtra' }]);
        if (!constituency) setConstituency(1);
      }
    };
    fetchConstituencies();
  }, [electionType]);

  const fetchLiveStats = useCallback(async () => {
    if (!constituency) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch(`${API}/api/v1/results/${constituency}?type=${encodeURIComponent(electionType)}`);
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.message || errData.error || `Status ${res.status}`);
      }
      
      const realData = await res.json();
      console.log('API Data:', realData);

      if (!realData || typeof realData !== 'object') {
        setError('Invalid response');
        return;
      }
      
      const candidates = Array.isArray(realData)
        ? realData
        : (Array.isArray(realData?.candidates) ? realData.candidates : []);

      if (!realData?.candidates && !Array.isArray(realData)) {
        setError('No candidates data');
        return;
      }

      const filteredCandidates = candidates.filter((item) => {
        const party = normalizeParty(item?.party);
        if (!party || !PARTY_WHITELIST.includes(party)) return false;
        const itemType = item?.type || item?.electionType || item?.scopeType || item?.scope_type;
        if (!itemType) return true;
        return normalizeType(itemType) === normalizeType(electionType);
      });

      const processedData = filteredCandidates.map((item, index) => ({
        ...item,
        votes: Number(item?.votes) || 0,
        fill: item?.fill || GOV_COLORS[index % GOV_COLORS.length]
      }));
      setData(processedData);
      setTotalVotes(processedData.reduce((acc, curr) => acc + (curr?.votes || 0), 0));
      setLastUpdated(new Date());
    } catch (err) {
      setError(err.message.includes("Failed to fetch") ? "Backend unreachable" : err.message);
    } finally {
      setLoading(false);
    }
  }, [constituency, electionType]);

  useEffect(() => {
    fetchLiveStats();
    const interval = setInterval(fetchLiveStats, pollInterval * 1000);
    return () => clearInterval(interval);
  }, [fetchLiveStats, pollInterval]);

  const currentConstituency = constituencies.find((c) => c.id === constituency)
    || constituencies.find((c) => normalizeName(c?.name) === normalizeName(constituency));

  const partySummary = useMemo(() => {
    const totals = new Map();
    safeData.forEach((item) => {
      const party = normalizeParty(item?.party || 'OTHER');
      if (!PARTY_WHITELIST.includes(party)) return;
      const votes = Number(item?.votes) || 0;
      totals.set(party, (totals.get(party) || 0) + votes);
    });
    return Array.from(totals.entries()).map(([party, votes]) => ({
      party,
      votes,
      color: PARTY_COLORS[party] || PARTY_COLORS.DEFAULT
    })).sort((a, b) => b.votes - a.votes);
  }, [safeData]);

  const totalPartyVotes = partySummary.reduce((acc, item) => acc + (item?.votes || 0), 0);
  const partySeatRows = partySummary.map((item, index) => {
    const won = index === 0 && safeData.length > 0 ? 1 : 0;
    const leading = index === 0 && safeData.length > 0 ? 1 : 0;
    return {
      ...item,
      won,
      leading,
      total: won + leading
    };
  });


  const handleConstituencySelect = (value) => {
    if (!value) return;
    const numeric = Number(value);
    const nextValue = Number.isNaN(numeric) ? value : numeric;
    if (!nextValue) return;
    setConstituency(nextValue);
    navigate(`/results/${nextValue}`);
  };

  const isDetailView = Boolean(params?.id);

  useEffect(() => {
    if (!mapRef.current) return;
    const mapSvg = MAPS_BY_TYPE[electionType];
    if (!mapSvg) {
      mapRef.current.innerHTML = '';
      return;
    }

    mapRef.current.innerHTML = mapSvg;

    const mapRoot = mapRef.current.querySelector('svg') || mapRef.current;
    const constituencyOrder = constituencies.map((item) => ({
      ...item,
      normalized: normalizeId(item?.name || '')
    })).filter((item) => item?.normalized);

    const regionCandidates = [
      'g#constituencies polygon, g#constituencies path',
      'g[id] polygon[fill]:not([fill="none"]), g[id] path[fill]:not([fill="none"])',
      'polygon[fill]:not([fill="none"]), path[fill]:not([fill="none"])'
    ];

    let regions = [];
    for (const selector of regionCandidates) {
      const nodes = Array.from(mapRoot.querySelectorAll(selector));
      if (nodes.length > 0) {
        regions = nodes;
        break;
      }
    }

    if (regions.length === 0) return;

    const normalizedConstituencies = new Set(constituencyOrder.map((item) => item.normalized));
    const hasNamedIds = regions.some((node) => normalizedConstituencies.has(normalizeId(node.getAttribute('id') || '')));

    if (!hasNamedIds && constituencyOrder.length > 0 && regions.length >= constituencyOrder.length) {
      regions.slice(0, constituencyOrder.length).forEach((node, index) => {
        node.setAttribute('id', constituencyOrder[index].normalized);
      });
    }

    const selectedName = currentConstituency?.name || (typeof constituency === 'string' ? constituency : '');
    const selectedId = normalizeId(selectedName);
    let matched = false;

    regions.forEach((node, index) => {
      const nodeId = normalizeId(node.getAttribute('id') || node.getAttribute('data-name') || '');
      const isMatch = selectedId && nodeId && nodeId === selectedId;
      if (isMatch) matched = true;
      node.setAttribute('data-region', String(index));
      node.setAttribute('fill', isMatch ? '#B21E2B' : '#CBD5F5');
    });

    if (!matched && constituencyOrder.length > 0) {
      const fallbackIndex = Math.max(0, constituencyOrder.findIndex((item) => item.normalized === selectedId));
      const fallbackNode = regions[fallbackIndex];
      if (fallbackNode) fallbackNode.setAttribute('fill', '#B21E2B');
    }
  }, [electionType, constituencies, currentConstituency, constituency]);

  return (
    <div className="space-y-6 animate-fade-in">
      {/* ECI HEADER */}
      <div className="rounded-xl overflow-hidden border border-red-200">
        <div className="bg-[#B21E2B] text-white px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div className="text-sm font-semibold tracking-wide">Election Commission of India</div>
          <div className="flex items-center gap-4 text-xs font-semibold">
            <Link to="/" className="flex items-center gap-1.5 hover:underline"><Home size={14} /> Home</Link>
            <button className="hover:underline">Hindi</button>
            <button onClick={fetchLiveStats} className="flex items-center gap-1.5 hover:underline"><RefreshCw size={14} /> Refresh</button>
          </div>
        </div>
        <div className="bg-white px-6 py-4 text-center">
          <h1 className="text-lg sm:text-xl font-extrabold text-dash-text">General Election to Assembly Constituencies: Trends &amp; Results</h1>
          <div className="mt-2 flex items-center justify-center gap-2 text-sm font-semibold text-dash-text-secondary">
            <span className="uppercase tracking-wider">{currentConstituency?.state || 'State'} {electionType} Results</span>
            <span className="h-[2px] w-12 bg-[#B21E2B] rounded-full" />
          </div>
        </div>
      </div>
      
      {/* STATUS STRIP */}
      <div className="dash-card px-5 py-3 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div className="flex items-center gap-3">
          {error ? (
            <span className="badge-red"><AlertCircle size={12} /> Error</span>
          ) : (
            <span className="badge-green"><span className="status-online" /> Live</span>
          )}
          <span className="text-xs font-semibold text-dash-text-secondary">
            Last Updated: {lastUpdated ? lastUpdated.toLocaleTimeString() : 'Syncing...'}
          </span>
        </div>
        <div className="flex items-center gap-3 flex-wrap">
          <select
            value={electionType}
            onChange={(e) => setElectionType(e.target.value)}
            className="px-3 py-2 bg-white border border-dash-border rounded-lg text-xs font-bold text-dash-text-secondary"
          >
            <option value="Lok Sabha">Lok Sabha</option>
            <option value="Vidhan Sabha">Vidhan Sabha</option>
            <option value="MCD">MCD</option>
          </select>
          <select
            value={pollInterval}
            onChange={e => setPollInterval(Number(e.target.value))}
            className="px-3 py-2 bg-white border border-dash-border rounded-lg text-xs font-bold text-dash-text-secondary"
          >
            <option value={5}>5s</option>
            <option value={10}>10s</option>
            <option value={30}>30s</option>
            <option value={60}>60s</option>
          </select>
          <button
            onClick={fetchLiveStats}
            disabled={loading}
            className="p-2.5 bg-white border border-dash-border rounded-lg text-dash-text-secondary hover:text-dash-primary transition disabled:opacity-50"
          >
            <RefreshCw size={16} className={loading ? "animate-spin" : ""} />
          </button>
        </div>
      </div>

      {/* ERROR */}
      {error && (
        <div className="dash-card p-5 border-red-300">
          <div className="flex items-center gap-3 text-red-600">
            <AlertCircle size={20} />
            <div>
              <p className="font-bold text-sm">{t('results.connectionError')}</p>
              <p className="text-xs text-red-500">{error}</p>
            </div>
            <button onClick={fetchLiveStats} className="ml-auto px-4 py-2 bg-red-50 text-red-700 rounded text-xs font-bold hover:bg-red-100 transition">
              {t('common.retry')}
            </button>
          </div>
        </div>
      )}

      {/* MAIN CONTENT */}
      {!error && (
        <>
          {!isDetailView && (
            <>
              {/* PARTY SUMMARY CARDS */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                {(partySeatRows.length > 0 ? partySeatRows : [{ party: 'No Data', total: 0, color: '#CBD5F5' }]).map((party) => (
                  <div key={party.party} className="dash-card px-4 py-3 flex items-center justify-between">
                    <div>
                      <p className="text-xs font-bold text-dash-text-secondary uppercase tracking-wider">{party.party}</p>
                      <p className="text-lg font-extrabold text-dash-text">{Number(party.total || 0)}</p>
                      <p className="text-[10px] text-dash-text-secondary">Seats</p>
                    </div>
                    <div className="w-12 h-12 rounded-full" style={{ backgroundColor: party.color }} />
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-[1.2fr_1fr] gap-4">
                {/* PARTY TABLE */}
                <div className="dash-card p-5">
                  <h3 className="font-bold text-dash-text text-sm mb-3">Party Performance</h3>
                  <table className="dash-table">
                    <thead>
                      <tr>
                        <th>Party</th>
                        <th>Won</th>
                        <th>Leading</th>
                        <th>Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      {partySeatRows.length > 0 ? partySeatRows.map((row) => (
                        <tr key={row.party}>
                          <td className="font-semibold text-dash-text">{row.party}</td>
                          <td>{row.won}</td>
                          <td>{row.leading}</td>
                          <td className="font-semibold">{row.total}</td>
                        </tr>
                      )) : (
                        <tr>
                          <td colSpan={4} className="text-center text-dash-text-secondary py-6">No Data Available</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {/* MAP + SELECT */}
                <div className="dash-card p-5 space-y-4">
                  <div>
                    <p className="text-xs font-bold text-dash-text-secondary uppercase tracking-wider">Select Constituency</p>
                    <select
                      value={String(constituency)}
                      onChange={(e) => handleConstituencySelect(e.target.value)}
                      className="mt-2 w-full px-3 py-2 bg-white border border-dash-border rounded-lg text-sm font-semibold text-dash-text"
                    >
                      {constituencies.length === 0 && (
                        <option value="">No Constituencies</option>
                      )}
                      {constituencies.map((c) => (
                        <option key={c.id} value={String(c.id)}>{c.name}</option>
                      ))}
                    </select>
                  </div>
                  <div className="rounded-xl border border-dash-border bg-slate-50 p-4 h-[300px] flex items-center justify-center overflow-hidden relative">
                    {MAPS_BY_TYPE[electionType] ? (
                      <div
                        ref={mapRef}
                        className="w-full h-full flex items-center justify-center overflow-hidden [&>svg]:max-w-full [&>svg]:max-h-full [&>svg]:h-auto [&>svg]:w-full"
                      />
                    ) : (
                      <p className="text-xs font-semibold text-dash-text-secondary">Map not available</p>
                    )}
                  </div>
                  <p className="text-xs text-dash-text-secondary">Selected area highlighted for drill-down.</p>
                </div>
              </div>
            </>
          )}

          {isDetailView && (
            <div className="dash-card p-6 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-bold text-dash-text-secondary uppercase tracking-wider">Assembly Constituency</p>
                  <h2 className="text-xl font-extrabold text-dash-text">
                    {currentConstituency?.id || '—'} - {currentConstituency?.name || 'Constituency'} ({currentConstituency?.state || 'State'})
                  </h2>
                </div>
                <Link to="/results" className="text-xs font-semibold text-dash-primary hover:underline">Back to Dashboard</Link>
              </div>
              <div className="flex items-center gap-2 text-xs font-semibold text-dash-text-secondary">
                Status as on Round 1/1
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                {(safeData.length > 0 ? safeData : [{ name: 'No Data', party: '—', votes: 0 }]).map((candidate, i) => {
                  const votes = candidate?.votes || 0;
                  const isWinner = leader?.name && candidate?.name === leader?.name;
                  return (
                    <div key={`${candidate?.name || 'candidate'}-${i}`} className={`border rounded-xl p-4 flex gap-4 shadow-sm ${isWinner ? 'border-emerald-400' : 'border-dash-border'}`}>
                      <div className="w-14 h-14 rounded-full bg-slate-200 flex items-center justify-center text-xs font-bold text-dash-text-secondary">
                        {candidate?.name ? candidate.name.split(' ').map((n) => n[0]).slice(0, 2).join('') : 'NA'}
                      </div>
                      <div className="flex-1">
                        <p className="text-sm font-bold text-dash-text">{candidate?.name || '—'}</p>
                        <p className="text-xs text-dash-text-secondary">{candidate?.party || '—'}</p>
                        <div className="mt-2 flex items-center gap-2">
                          <span className={`text-xs font-semibold ${isWinner ? 'text-emerald-600' : 'text-red-500'}`}>
                            {isWinner ? 'Won' : 'Lost'}
                          </span>
                          <span className="text-xs font-semibold text-dash-text">{votes.toLocaleString()} (+{Math.max(votes - (safeData[1]?.votes || 0), 0).toLocaleString()})</span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {loading && (
            <div className="dash-card p-5">
              <p className="text-sm font-bold text-dash-text">Loading...</p>
            </div>
          )}

          {!loading && safeData.length === 0 && (
            <div className="dash-card p-5">
              <p className="text-sm font-bold text-dash-text">No Data Available</p>
            </div>
          )}

          {/* CHARTS */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="dash-card p-5">
              <h3 className="font-bold text-dash-text text-sm mb-4">Party Seats</h3>
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={partySeatRows} dataKey="total" nameKey="party" innerRadius={60} outerRadius={100} paddingAngle={3}>
                      {partySeatRows.map((entry, i) => (
                        <Cell key={`seat-${i}`} fill={entry?.color || PARTY_COLORS.DEFAULT} />
                      ))}
                    </Pie>
                    <Legend verticalAlign="bottom" height={36} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
            </div>

            <div className="dash-card p-5">
              <h3 className="font-bold text-dash-text text-sm mb-4">Vote Share</h3>
              <div className="h-[280px]">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={partySummary} dataKey="votes" nameKey="party" outerRadius={110}>
                      {partySummary.map((entry, i) => (
                        <Cell key={`vote-${i}`} fill={entry?.color || PARTY_COLORS.DEFAULT} />
                      ))}
                    </Pie>
                    <Legend verticalAlign="bottom" height={36} />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <p className="text-xs text-dash-text-secondary mt-2">Total votes: {totalPartyVotes.toLocaleString()}</p>
            </div>
          </div>

          {/* BAR CHART */}
          <div className="dash-card p-5">
            <div className="flex items-center justify-between mb-5 pb-3 border-b border-dash-border">
              <div className="flex items-center gap-3">
                <div className="w-9 h-9 rounded-lg bg-orange-50 flex items-center justify-center text-dash-accent">
                  <Activity size={18} />
                </div>
                <div>
                  <h3 className="font-bold text-dash-text text-sm">Vote Tally</h3>
                  <p className="text-[10px] text-dash-text-secondary font-bold uppercase tracking-wider">Database Verified</p>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="flex items-center gap-1.5 px-2.5 py-1 bg-green-50 text-dash-success rounded text-[10px] font-bold">
                  <ShieldCheck size={12} /> Verified
                </span>
                <span className="flex items-center gap-1.5 px-2.5 py-1 bg-blue-50 text-dash-primary rounded text-[10px] font-bold">
                  <Clock size={12} /> Auto-refresh {pollInterval}s
                </span>
              </div>
            </div>
            
            <div className="h-[400px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={safeData} margin={{ top: 20, right: 20, left: 0, bottom: 10 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#e2e8f0" />
                  <XAxis dataKey="name" axisLine={false} tickLine={false} tick={{ fill: '#1e293b', fontSize: 13, fontWeight: 700 }} dy={10} />
                  <YAxis axisLine={false} tickLine={false} tick={{ fill: '#64748b', fontSize: 11 }} allowDecimals={false} />
                  <Tooltip 
                    cursor={{ fill: '#f8fafc', opacity: 0.5 }} 
                    contentStyle={{ borderRadius: '8px', border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.08)', fontWeight: 'bold' }}
                    formatter={(value) => [`${value} votes`, 'Votes']}
                    labelFormatter={(label) => {
                      const c = safeData.find((d) => d?.name === label);
                      return c ? `${label} (${c?.party || '—'})` : label;
                    }}
                  />
                  <Bar dataKey="votes" radius={[4, 4, 0, 0]} barSize={55} animationDuration={1200}>
                    {safeData.map((entry, i) => (
                      <Cell key={i} fill={entry?.fill} />
                    ))}
                    <LabelList dataKey="votes" position="top" fill="#1e293b" fontSize={12} fontWeight="bold" offset={8} />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}

      {/* FOOTER */}
      <div className="rounded-xl overflow-hidden border border-red-200">
        <div className="bg-[#B21E2B] text-white px-5 py-2 text-xs font-semibold text-center">
          Last Updated at {lastUpdated ? lastUpdated.toLocaleTimeString() : 'Syncing...'}
        </div>
      </div>
    </div>
  );
};

export default Result;