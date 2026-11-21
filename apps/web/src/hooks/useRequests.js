import { useState, useEffect, useCallback, useRef } from 'react';
import { authFetch } from '../lib/auth';
import { REQUEST_RETENTION_DAYS } from '../lib/config';

const API_BASE = '/api';

// `poll` refreshes page one every 5s; turned off while the realtime stream is live.
export function useRequests(webhookEndpoint, { poll = true } = {}) {
  const [requests, setRequests] = useState([]);
  const [loading, setLoading] = useState(false);
  const [totalPages, setTotalPages] = useState(0);
  const [page, setPage] = useState(0);
  const [limit] = useState(20);
  const [retentionDays, setRetentionDays] = useState(REQUEST_RETENTION_DAYS);

  const pollingInterval = useRef(null);

  const fetchRequests = useCallback(async (showLoader = true) => {
    if (!webhookEndpoint) return;
    if (showLoader) setLoading(true);

    try {
      const response = await authFetch(
        `${API_BASE}/webhooks/${webhookEndpoint}/requests?limit=${limit}&offset=${page * limit}`
      );
      const data = await response.json();
      setRequests(data?.data ?? []);
      setTotalPages(data?.totalPages ?? 0);
      if (data?.retention_days > 0) setRetentionDays(data.retention_days);
    } catch (error) {
      console.error('Failed to fetch requests:', error);
      throw error;
    } finally {
      if (showLoader) setLoading(false);
    }
  }, [webhookEndpoint, page, limit]);

  useEffect(() => {
    fetchRequests();
  }, [fetchRequests]);

  useEffect(() => {
    if (!webhookEndpoint || page !== 0 || !poll) {
      if (pollingInterval.current) clearInterval(pollingInterval.current);
      return;
    }

    // Background tabs skip ticks: every poll is a D1 query, and nobody is looking.
    pollingInterval.current = setInterval(() => {
      if (document.hidden) return;
      fetchRequests(false).catch(() => {});
    }, 5000);

    return () => {
      if (pollingInterval.current) clearInterval(pollingInterval.current);
    };
  }, [webhookEndpoint, page, poll, fetchRequests]);

  return {
    requests,
    loading,
    totalPages,
    page,
    setPage,
    fetchRequests,
    retentionDays,
  };
}
