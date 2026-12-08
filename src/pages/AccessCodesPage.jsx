import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Helmet } from 'react-helmet';
import { motion } from 'framer-motion';
import { Loader2, Key, Calendar, Clock, Info, RefreshCw, AlertCircle, QrCode, Shield, BookOpen } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { toast } from '@/components/ui/use-toast';
import { supabase } from '@/lib/customSupabaseClient';
import { format, parseISO, isPast } from 'date-fns';
import { QRCodeSVG } from 'qrcode.react';
import { buildAccessCodesQrUrl, buildHowToGuidesQrUrl } from '@/utils/buildPortalQrUrls';
import { parseEdgeFunctionError } from '@/utils/parseEdgeFunctionError';
import { PickupLocationInfoButton } from '@/components/customer-portal/PickupLocationInfoButton';
import { getBookingWindow, isBookingEnded, isWithinPinGenerationWindow } from '@/utils/pinTiming';
import { convertTo12Hour } from '@/utils/timeFormatConverter';
import { formatBookingServiceLabel } from '@/utils/displayPlanName';
import {
  ACCESS_CODE_DELIVERY_BODY,
  ACCESS_CODE_DELIVERY_TITLE,
  bookingAccessCodeNotApplicable,
  bookingNeedsYardAccessCode,
  isTrailerAccessCodeService,
} from '@/utils/yardAccessCode';

const PENDING_POLL_MS = 30_000;
const PENDING_POLL_MAX_MS = 20 * 60 * 1000;
const ACTIVE_BOOKING_STATUSES = [
  'Confirmed',
  'confirmed',
  'Delivered',
  'delivered',
  'waiting_to_be_returned',
  'Rescheduled',
  'rescheduled',
];

export const AccessCodesPage = ({ customerData }) => {
  const [loading, setLoading] = useState(true);
  const [accessCode, setAccessCode] = useState(null);
  const [accessCodes, setAccessCodes] = useState([]);
  const [booking, setBooking] = useState(null);
  const [eligibleBookings, setEligibleBookings] = useState([]);
  const [selectedBookingId, setSelectedBookingId] = useState(null);
  const [error, setError] = useState(null);
  const [magicLinkToken, setMagicLinkToken] = useState(null);
  const [generatingQR, setGeneratingQR] = useState(false);
  const [generatingPin, setGeneratingPin] = useState(false);
  const [retryCount, setRetryCount] = useState(0);
  const [issuingToLock, setIssuingToLock] = useState(false);
  const MAX_RETRIES = 5;
  const hasLoadedOnceRef = useRef(false);
  const pendingPollStartedAtRef = useRef(null);
  const selectedBookingIdRef = useRef(null);
  const customerId = customerData?.id;
  selectedBookingIdRef.current = selectedBookingId;

  const fetchAccessCode = useCallback(async ({ silent = false, preferBookingId = null } = {}) => {
    const context = 'AccessCodesPage-fetchAccessCode';
    if (!customerData?.id) return;

    try {
      if (!silent || !hasLoadedOnceRef.current) {
        setLoading(true);
      }
      setError(null);

      console.log(`[${context}] Starting fetch for customer:`, customerData.id);

      const { data: bookingRows, error: bookingError } = await supabase
        .from('bookings')
        .select('*')
        .eq('customer_id', customerData.id)
        .in('status', ACTIVE_BOOKING_STATUSES)
        .order('drop_off_date', { ascending: true });

      if (bookingError) {
        console.error(`[${context}] Booking query error:`, bookingError);
        throw new Error('Failed to fetch booking details');
      }

      const trailerBookings = (bookingRows || []).filter(isTrailerAccessCodeService);
      setEligibleBookings(trailerBookings);

      if (!trailerBookings.length) {
        console.log(`[${context}] No active rental found`);
        setError('No active rental found');
        setBooking(null);
        setSelectedBookingId(null);
        setAccessCode(null);
        return;
      }

      const requestedId = preferBookingId || selectedBookingIdRef.current;
      const preferredPickup = trailerBookings.find(bookingNeedsYardAccessCode);
      const bookingData =
        trailerBookings.find((row) => Number(row.id) === Number(requestedId)) ||
        preferredPickup ||
        trailerBookings[0];

      setSelectedBookingId(bookingData.id);
      setBooking(bookingData);

      if (bookingAccessCodeNotApplicable(bookingData)) {
        setAccessCode(null);
        setAccessCodes([]);
        setIssuingToLock(false);
        setMagicLinkToken(null);
        return;
      }

      if (!bookingNeedsYardAccessCode(bookingData)) {
        setError('This service does not require an access code');
        setAccessCode(null);
        setAccessCodes([]);
        return;
      }

      const orderId = bookingData.id;

      const { data: accessCodeData, error: accessCodeError } = await supabase
        .from('rental_access_codes')
        .select('*')
        .eq('order_id', orderId)
        .eq('status', 'active')
        .order('created_at', { ascending: false });

      if (accessCodeError) {
        console.error(`[${context}] Access code query error:`, accessCodeError);
      }

      const visibleCodes = bookingData.pin_failsafe_at
        ? (accessCodeData || []).filter((row) => row.pin_type === 'algopin' || row.pin_type === 'iglookey')
        : (accessCodeData || []);
      setAccessCodes(visibleCodes);
      if (visibleCodes.length > 0) {
        const codeRecord = bookingData.pin_failsafe_at
          ? (visibleCodes.find((row) => row.pin_type === 'algopin') || visibleCodes[0])
          : (visibleCodes.find((row) => row.pin_type === 'bridge_proxied') ||
            visibleCodes.find((row) => row.pin_type === 'algopin') ||
            visibleCodes[0]);
        setAccessCode(codeRecord);
        setIssuingToLock(!!codeRecord.access_pin && !codeRecord.lock_confirmed_at && codeRecord.pin_type === 'bridge_proxied');
        if (codeRecord.access_pin && (codeRecord.lock_confirmed_at || codeRecord.pin_type === 'algopin')) {
          setRetryCount(0);
          pendingPollStartedAtRef.current = null;
        } else if (codeRecord.access_pin && !codeRecord.lock_confirmed_at) {
          setIssuingToLock(true);
        }
      } else {
        setAccessCode(null);
        setAccessCodes([]);
        setIssuingToLock(false);
      }
    } catch (err) {
      console.error(`[${context}] Unexpected error:`, err);
      setError(err.message);
      if (!silent) {
        toast({
          title: 'Error',
          description: err.message,
          variant: 'destructive'
        });
      }
    } finally {
      hasLoadedOnceRef.current = true;
      setLoading(false);
    }
  }, [customerData]);

  useEffect(() => {
    if (customerId) {
      fetchAccessCode({ silent: false });
    }
  }, [customerId, fetchAccessCode]);

  // While inside the PIN window and no confirmed PIN yet, poll quietly every 30s (max 20 min).
  useEffect(() => {
    if (!booking || bookingAccessCodeNotApplicable(booking) || !bookingNeedsYardAccessCode(booking)) return;
    const pinReady =
      !!accessCode?.access_pin &&
      (!!accessCode.lock_confirmed_at || accessCode.pin_type === 'algopin');
    const windowOpen = isWithinPinGenerationWindow(booking) && !isBookingEnded(booking);
    if (!windowOpen || pinReady) {
      pendingPollStartedAtRef.current = null;
      return;
    }

    if (!pendingPollStartedAtRef.current) {
      pendingPollStartedAtRef.current = Date.now();
    }

    const intervalId = setInterval(() => {
      const started = pendingPollStartedAtRef.current || Date.now();
      if (Date.now() - started > PENDING_POLL_MAX_MS) {
        clearInterval(intervalId);
        return;
      }
      fetchAccessCode({ silent: true });
    }, PENDING_POLL_MS);

    return () => clearInterval(intervalId);
  }, [booking, accessCode, fetchAccessCode]);

  // Realtime: pick up PIN rows as soon as the server writes them.
  useEffect(() => {
    if (!booking?.id || bookingAccessCodeNotApplicable(booking) || !bookingNeedsYardAccessCode(booking)) return;

    const channel = supabase
      .channel(`access-codes-order-${booking.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'rental_access_codes',
          filter: `order_id=eq.${booking.id}`,
        },
        () => {
          fetchAccessCode({ silent: true, preferBookingId: booking.id });
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [booking, fetchAccessCode]);

  const generateMagicLinkToken = async () => {
    const context = 'AccessCodesPage-generateMagicLink';
    if (!booking?.id || bookingAccessCodeNotApplicable(booking)) return;

    try {
      setGeneratingQR(true);

      console.log(`[${context}] Generating magic link token for customer:`, {
        customerId: customerData.id,
        phone: customerData.phone
      });

      const { data, error } = await supabase.functions.invoke('generate-magic-link-token', {
        body: {
          customer_id: customerData.id,
          phone: customerData.phone,
          order_id: booking?.id,
        }
      });

      if (error) {
        console.error(`[${context}] Token generation error:`, error);
        throw error;
      }

      console.log(`[${context}] Magic link token generated:`, {
        token: data.token,
        expiresAt: data.expires_at
      });

      setMagicLinkToken(data.token);

      // Create magic link URL
      const magicLinkUrl = buildAccessCodesQrUrl({
        token: data.token,
        portalNumber: customerData.customer_id_text,
        phone: customerData.phone,
        orderId: booking?.id,
      });
      
      console.log(`[${context}] QR code URL: ${magicLinkUrl}`);

    } catch (err) {
      console.error(`[${context}] Failed to generate magic link:`, err);
      toast({
        title: 'Error',
        description: 'Failed to generate QR code',
        variant: 'destructive'
      });
    } finally {
      setGeneratingQR(false);
    }
  };

  useEffect(() => {
    setMagicLinkToken(null);
    if (
      customerData &&
      booking &&
      bookingNeedsYardAccessCode(booking) &&
      !bookingAccessCodeNotApplicable(booking) &&
      !generatingQR
    ) {
      generateMagicLinkToken();
    }
  }, [customerData, booking?.id]);

  const handleSelectBooking = (nextId) => {
    const id = Number(nextId);
    if (!Number.isFinite(id) || id === Number(selectedBookingId)) return;
    setSelectedBookingId(id);
    setRetryCount(0);
    setAccessCode(null);
    setMagicLinkToken(null);
    fetchAccessCode({ silent: false, preferBookingId: id });
  };

  const handleRefreshClick = () => {
    console.log('[AccessCodesPage] Manual refresh button clicked');
    
    if (retryCount >= MAX_RETRIES) {
      console.log('[AccessCodesPage] Max retries reached, not fetching');
      toast({
        title: 'Maximum Retries Reached',
        description: 'Please contact support if your access code has not appeared.',
        variant: 'destructive'
      });
      return;
    }

    setRetryCount(prev => prev + 1);
    console.log(`[AccessCodesPage] Retry count: ${retryCount + 1}/${MAX_RETRIES}`);
    fetchAccessCode({ silent: true });
  };

  const handleGeneratePin = async () => {
    if (!booking?.id) {
      toast({
        title: 'Booking Not Ready',
        description: 'Please refresh and try again.',
        variant: 'destructive'
      });
      return;
    }

    if (bookingAccessCodeNotApplicable(booking)) {
      toast({
        title: ACCESS_CODE_DELIVERY_TITLE,
        description: ACCESS_CODE_DELIVERY_BODY,
        variant: 'destructive',
      });
      return;
    }

    if (isBookingEnded(booking)) {
      toast({
        title: 'Rental Ended',
        description: 'This rental period has ended. Access codes are no longer available.',
        variant: 'destructive'
      });
      return;
    }

    if (!isWithinPinGenerationWindow(booking)) {
      toast({
        title: 'Not Available Yet',
        description: 'Access codes are issued 12 hours before your scheduled pickup.',
        variant: 'destructive'
      });
      return;
    }

    setRetryCount(0);

    try {
      setGeneratingPin(true);

      const { data, error } = await supabase.functions.invoke('generate-pin', {
        body: {
          bookingId: booking.id,
          callerType: 'customer'
        }
      });

      if (error) {
        throw new Error(await parseEdgeFunctionError(error, data));
      }
      if (data?.success === false || !data?.pin) {
        throw new Error(data?.error || 'Failed to generate access PIN');
      }

      setAccessCode({
        order_id: booking.id,
        access_pin: data.pin,
        pin_id: data.pinId || '',
        pin_type: data.pinType || '',
        start_time: `${booking.drop_off_date}T00:00:00Z`,
        end_time: `${booking.pickup_date}T23:59:59Z`,
        status: 'active',
        lock_confirmed_at: data.lockConfirmed ? new Date().toISOString() : null,
      });
      setIssuingToLock(!data.lockConfirmed && data.pinType === 'bridge_proxied');
      setRetryCount(0);
      await fetchAccessCode({ silent: true });

      toast({
        title: data.lockConfirmed ? 'Access PIN Ready' : 'PIN Issuing to Lock',
        description: data.lockConfirmed
          ? 'Your access PIN is confirmed and ready.'
          : 'Your PIN was queued on the lock. This page will update when confirmation arrives.',
      });
    } catch (err) {
      console.error('[AccessCodesPage] Generate PIN error:', err);
      toast({
        title: 'PIN Generation Failed',
        description: err.message || 'Unable to generate your access PIN. Please try again or contact support.',
        variant: 'destructive'
      });
    } finally {
      setGeneratingPin(false);
    }
  };

  const formatDateTime = (dateStr, timeSlot) => {
    if (!dateStr) return 'N/A';
    try {
      const date = parseISO(dateStr);
      const dateFormatted = format(date, 'MMM dd, yyyy');
      const timeLabel = timeSlot ? convertTo12Hour(timeSlot) || timeSlot : '';
      return `${dateFormatted}${timeLabel ? ` at ${timeLabel}` : ''}`;
    } catch (e) {
      return dateStr;
    }
  };

  const isRentalExpired = () => {
    if (booking && isBookingEnded(booking)) return true;
    if (!accessCode?.end_time) return false;
    try {
      return isPast(parseISO(accessCode.end_time));
    } catch {
      return false;
    }
  };

  const deliveryOnly = booking ? bookingAccessCodeNotApplicable(booking) : false;
  const pinWindowOpen = booking && !deliveryOnly ? isWithinPinGenerationWindow(booking) : false;
  const bookingEnded = booking ? isBookingEnded(booking) : false;
  const pinEligibleFrom = booking && !deliveryOnly ? new Date(getBookingWindow(booking).pinEligibleFromMs) : null;
  const pinReady =
    !deliveryOnly &&
    !!accessCode?.access_pin &&
    (!!accessCode.lock_confirmed_at || accessCode.pin_type === 'algopin');
  const iglooKeyUrl = (accessCodes || []).find((row) => row.pin_type === 'iglookey' && row.shareable_url)?.shareable_url || '';
  const isBackupPin = pinReady && (accessCode?.pin_type === 'algopin' || Boolean(iglooKeyUrl));
  const pinPendingInWindow = !deliveryOnly && pinWindowOpen && !bookingEnded && !pinReady;
  // Customer-visible window uses appointment times (no hidden grace hour on end_time).
  const visibleStartLabel = booking
    ? formatDateTime(booking.drop_off_date, booking.drop_off_time_slot)
    : 'N/A';
  const visibleEndLabel = booking
    ? formatDateTime(booking.pickup_date, booking.pickup_time_slot)
    : 'N/A';
  const serviceLabel = formatBookingServiceLabel(
    booking?.plan?.name,
    Boolean(booking?.addons?.isDelivery || booking?.addons?.deliveryService),
  );

  if (loading) {
    return (
      <div className="flex items-center justify-center min-h-[400px]">
        <div className="text-center space-y-4">
          <Loader2 className="h-12 w-12 text-yellow-400 animate-spin mx-auto" />
          <p className="text-white text-lg font-medium">Loading your access code...</p>
        </div>
      </div>
    );
  }

  if (error && !booking) {
    return (
      <Card className="bg-white/10 backdrop-blur-lg border-white/20">
        <CardHeader>
          <CardTitle className="text-white flex items-center gap-2">
            <AlertCircle className="h-6 w-6 text-red-400" />
            No Active Rental
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-white">{error}</p>
          <Button onClick={handleRefreshClick} variant="outline" className="border-white/30 text-white hover:bg-white/10">
            <RefreshCw className="h-4 w-4 mr-2" />
            Refresh
          </Button>
        </CardContent>
      </Card>
    );
  }

  const magicLinkUrl = magicLinkToken
    ? buildAccessCodesQrUrl({
      token: magicLinkToken,
      portalNumber: customerData?.customer_id_text,
      phone: customerData?.phone,
      orderId: booking?.id,
    })
    : '';
  const safetyVideoUrl = buildHowToGuidesQrUrl({
    token: magicLinkToken,
    portalNumber: customerData?.customer_id_text,
    phone: customerData?.phone,
    orderId: booking?.id,
  });

  return (
    <>
      <Helmet>
        <title>Access Codes - Customer Portal</title>
        <meta name="description" content="View your trailer rental access codes and instructions" />
      </Helmet>

      <div className="space-y-6">
        {/* Page Header */}
        <motion.div
          initial={{ opacity: 0, y: -20 }}
          animate={{ opacity: 1, y: 0 }}
        >
          <h1 className="text-3xl font-bold text-white mb-2">Access Codes</h1>
          <p className="text-blue-200">Your rental access information and QR codes</p>
        </motion.div>

        {/* Rental Details */}
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
        >
          <Card className="bg-white/10 backdrop-blur-lg border-white/20">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="text-white flex items-center gap-2">
                  <Calendar className="h-5 w-5 text-yellow-400" />
                  Rental Details
                </CardTitle>
                <PickupLocationInfoButton />
              </div>
            </CardHeader>
            <CardContent className="space-y-3 text-white">
              {eligibleBookings.length > 1 && (
                <div>
                  <p className="text-sm text-blue-200 mb-1">Booking</p>
                  <select
                    className="w-full rounded-md border border-white/20 bg-black/40 px-3 py-2 text-white"
                    value={selectedBookingId || booking?.id || ''}
                    onChange={(event) => handleSelectBooking(event.target.value)}
                  >
                    {eligibleBookings.map((row) => {
                      const delivery = bookingAccessCodeNotApplicable(row);
                      const label = formatBookingServiceLabel(
                        row.plan?.name,
                        Boolean(row.addons?.isDelivery || row.addons?.deliveryService),
                      );
                      return (
                        <option key={row.id} value={row.id}>
                          #{row.id} · {label}
                          {delivery ? ' (delivery — no padlock code)' : ''}
                        </option>
                      );
                    })}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-blue-200">Customer Name</p>
                  <p className="font-medium text-lg">
                    {customerData?.first_name && customerData?.last_name 
                      ? `${customerData.first_name} ${customerData.last_name}`
                      : customerData?.name || 'N/A'
                    }
                  </p>
                </div>
                <div>
                  <p className="text-sm text-blue-200">Order ID</p>
                  <p className="font-medium text-lg">#{booking?.id}</p>
                </div>
              </div>

              <div>
                <p className="text-sm text-blue-200">Service Type</p>
                  <p className="font-medium text-lg">{serviceLabel || 'Dump Trailer Rental'}</p>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <p className="text-sm text-blue-200 flex items-center gap-1">
                    <Clock className="h-4 w-4" />
                    Pickup Date & Time
                  </p>
                  <p className="font-medium">
                    {formatDateTime(booking?.drop_off_date, booking?.drop_off_time_slot)}
                  </p>
                </div>
                <div>
                  <p className="text-sm text-blue-200 flex items-center gap-1">
                    <Clock className="h-4 w-4" />
                    Return Date & Time
                  </p>
                  <p className="font-medium">
                    {formatDateTime(booking?.pickup_date, booking?.pickup_time_slot)}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </motion.div>

        {/* ACCESS PIN DISPLAY */}
        <motion.div
          initial={{ opacity: 0, scale: 0.95 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ delay: 0.2 }}
        >
          {deliveryOnly ? (
            <Card className="bg-blue-50/90 backdrop-blur-sm border-blue-200">
              <CardContent className="p-8 text-center">
                <Info className="h-16 w-16 text-blue-600 mx-auto mb-4" />
                <h2 className="text-2xl font-bold text-blue-900 mb-2">{ACCESS_CODE_DELIVERY_TITLE}</h2>
                <p className="text-blue-800 text-lg mb-2">
                  {ACCESS_CODE_DELIVERY_BODY}
                </p>
                <p className="text-sm text-blue-700">
                  Delivery window: {formatDateTime(booking?.drop_off_date, booking?.drop_off_time_slot)}
                </p>
              </CardContent>
            </Card>
          ) : isRentalExpired() ? (
            <Card className="bg-red-900/30 backdrop-blur-lg border-red-500/50">
              <CardContent className="p-8 text-center">
                <AlertCircle className="h-16 w-16 text-red-400 mx-auto mb-4" />
                <h2 className="text-2xl font-bold text-white mb-2">Rental Period Ended</h2>
                <p className="text-red-200 text-lg">
                  This rental period has ended. Your access code is no longer valid.
                </p>
              </CardContent>
            </Card>
          ) : !pinWindowOpen ? (
            <Card className="bg-blue-50/90 backdrop-blur-sm border-blue-200">
              <CardContent className="p-8 text-center">
                <Clock className="h-16 w-16 text-blue-600 mx-auto mb-4" />
                <h2 className="text-2xl font-bold text-blue-900 mb-2">Access Code Not Yet Available</h2>
                <p className="text-blue-800 text-lg mb-4">
                  Your access code will be available 12 hours before your scheduled pickup
                  {pinEligibleFrom ? (
                    <> on <strong>{format(pinEligibleFrom, 'MMM dd, yyyy')} at {format(pinEligibleFrom, 'h:mm a')}</strong></>
                  ) : null}.
                </p>
                <p className="text-sm text-blue-700">
                  Scheduled pickup: {formatDateTime(booking?.drop_off_date, booking?.drop_off_time_slot)}
                </p>
              </CardContent>
            </Card>
          ) : pinReady ? (
            <>
              {iglooKeyUrl && (
                <Card className="bg-slate-900 backdrop-blur-lg border-sky-400/50 shadow-2xl">
                  <CardContent className="p-8 md:p-12">
                    <div className="text-center space-y-6">
                      <div>
                        <p className="text-xs uppercase tracking-widest text-sky-300 font-semibold mb-2">
                          Primary — Bluetooth unlock
                        </p>
                        <div className="bg-white rounded-lg p-4 inline-block">
                          <QRCodeSVG value={iglooKeyUrl} size={220} level="M" />
                        </div>
                        <p className="text-sm text-gray-300 mt-3 max-w-md mx-auto">
                          Scan this with your phone at the padlock. Android Chrome works without an app; iPhone may prompt for the Igloo app.
                        </p>
                      </div>
                      <Button asChild className="bg-yellow-400 hover:bg-yellow-300 text-slate-900 font-bold">
                        <a href={iglooKeyUrl} target="_blank" rel="noreferrer">
                          Open unlock link
                        </a>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              )}
              <Card className="bg-slate-900 backdrop-blur-lg border-yellow-400/50 shadow-2xl">
                <CardContent className="p-8 md:p-12">
                  <div className="text-center space-y-6">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-yellow-400 font-semibold mb-2">
                        {isBackupPin ? 'BACKUP KEYPAD PIN' : 'YOUR ACCESS PIN'}
                      </p>
                      <div className="bg-slate-950 rounded-lg p-8 inline-block">
                        <p className="text-6xl md:text-7xl lg:text-8xl font-bold font-mono text-white tracking-wider">
                          {accessCode.access_pin}
                        </p>
                      </div>
                      <p className="text-sm text-gray-400 mt-3">
                        Enter this code at the lock
                      </p>
                      {booking?.pin_failsafe_at && (
                        <p className="text-sm text-amber-200 mt-3 max-w-md mx-auto">
                          This code replaced your custom PIN because the lock did not confirm it before your appointment window.
                        </p>
                      )}
                    </div>

                    {(booking?.drop_off_date || accessCode.start_time) && (
                      <div className="border-t border-white/10 pt-6">
                        <p className="text-white font-medium">
                          Valid from:{' '}
                          <span className="text-yellow-400">
                            {visibleStartLabel}
                          </span>
                          {' '}to{' '}
                          <span className="text-yellow-400">
                            {visibleEndLabel}
                          </span>
                        </p>
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>

              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ delay: 0.3 }}
              >
                <Card className="bg-blue-50/90 backdrop-blur-sm border-blue-200">
                  <CardContent className="p-6">
                    <div className="flex gap-4">
                      <div className="flex-shrink-0">
                        <div className="bg-blue-100 rounded-full p-2">
                          <Info className="h-6 w-6 text-blue-600" />
                        </div>
                      </div>
                      <div>
                        <h3 className="font-semibold text-blue-900 mb-2 text-lg">Important Information</h3>
                        <p className="text-blue-800 text-base leading-relaxed">
                          ⏰ This access code is valid <strong>ONLY</strong> during your scheduled rental period from{' '}
                          <strong>{visibleStartLabel}</strong> to{' '}
                          <strong>{visibleEndLabel}</strong>. 
                          The code will not work before or after these times. Please ensure you access the trailer within your rental window.
                        </p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </motion.div>
            </>
          ) : (
            <div className="space-y-6">
            {iglooKeyUrl && (
              <Card className="bg-slate-900 backdrop-blur-lg border-sky-400/50 shadow-2xl">
                <CardContent className="p-8 md:p-12">
                  <div className="text-center space-y-6">
                    <div>
                      <p className="text-xs uppercase tracking-widest text-sky-300 font-semibold mb-2">
                        Primary — Bluetooth unlock
                      </p>
                      <div className="bg-white rounded-lg p-4 inline-block">
                        <QRCodeSVG value={iglooKeyUrl} size={220} level="M" />
                      </div>
                      <p className="text-sm text-gray-300 mt-3 max-w-md mx-auto">
                        Scan this with your phone at the padlock. Android Chrome works without an app; iPhone may prompt for the Igloo app.
                      </p>
                    </div>
                    <Button asChild className="bg-yellow-400 hover:bg-yellow-300 text-slate-900 font-bold">
                      <a href={iglooKeyUrl} target="_blank" rel="noreferrer">
                        Open unlock link
                      </a>
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
            <Card className="bg-yellow-50/90 backdrop-blur-sm border-yellow-200">
              <CardContent className="p-8 text-center">
                <Key className="h-16 w-16 text-yellow-600 mx-auto mb-4" />
                <h2 className="text-2xl font-bold text-yellow-900 mb-2">
                  {issuingToLock || accessCode?.access_pin
                    ? 'Issuing backup PIN to the lock…'
                    : iglooKeyUrl
                      ? 'Need a backup keypad PIN?'
                      : 'Preparing Your Access PIN'}
                </h2>
                
                {retryCount >= MAX_RETRIES ? (
                  <>
                    <p className="text-red-800 text-lg mb-4 font-semibold">
                      Your PIN is taking longer than expected. Support has been or will be alerted automatically. You can still try generating manually or contact us.
                    </p>
                    <p className="text-sm text-yellow-700 mb-6">
                      Maximum refresh attempts ({MAX_RETRIES}) reached.
                    </p>
                  </>
                ) : (
                  <>
                    <p className="text-yellow-800 text-lg mb-6">
                      {issuingToLock || accessCode?.access_pin
                        ? 'Your backup PIN was sent to the padlock and we are waiting for confirmation. This usually finishes within a few minutes.'
                        : iglooKeyUrl
                          ? 'The Bluetooth link above is the way to unlock. Generate a keypad PIN here if the phone link is not working.'
                          : 'Your pickup window is open. Our system creates your PIN automatically within about 5 minutes. You can also generate it manually below.'}
                    </p>
                    {retryCount > 0 && (
                      <p className="text-sm text-yellow-700 mb-4">
                        Refresh attempts: {retryCount} of {MAX_RETRIES}
                      </p>
                    )}
                  </>
                )}
                
                <div className="flex flex-col sm:flex-row gap-3 justify-center">
                  <Button 
                    onClick={handleGeneratePin}
                    disabled={generatingPin || !pinWindowOpen}
                    className="bg-yellow-600 hover:bg-yellow-700 text-white"
                  >
                    {generatingPin ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        Generating...
                      </>
                    ) : (
                      <>
                        <Key className="h-4 w-4 mr-2" />
                        {iglooKeyUrl ? 'Generate backup keypad PIN' : 'Generate Access PIN'}
                      </>
                    )}
                  </Button>

                  <Button 
                    onClick={handleRefreshClick}
                    disabled={retryCount >= MAX_RETRIES || generatingPin}
                    variant="outline"
                    className={`${
                      retryCount >= MAX_RETRIES 
                        ? 'bg-gray-400 cursor-not-allowed' 
                        : 'border-yellow-600 text-yellow-800 hover:bg-yellow-100'
                    }`}
                  >
                    <RefreshCw className="h-4 w-4 mr-2" />
                    {retryCount >= MAX_RETRIES ? 'Max Retries Reached' : 'Refresh Now'}
                  </Button>
                </div>
                
                {retryCount < MAX_RETRIES && pinPendingInWindow && (
                  <p className="text-xs text-yellow-700 mt-4">
                    This page checks automatically every 30 seconds while your PIN is pending.
                  </p>
                )}
              </CardContent>
            </Card>
            </div>
          )}
        </motion.div>

        {/* QR Codes Section */}
        {pinReady && pinWindowOpen && !isRentalExpired() && (
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
          >
            <Card className="bg-white/10 backdrop-blur-lg border-white/20">
              <CardHeader>
                <CardTitle className="text-white flex items-center gap-2">
                  <QrCode className="h-5 w-5 text-yellow-400" />
                  Quick Access QR Codes
                </CardTitle>
                <CardDescription className="text-blue-200">
                  Scan these codes for quick access to your information
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                  {iglooKeyUrl && (
                    <div className="bg-white rounded-lg p-6 text-center space-y-4">
                      <div className="bg-sky-100 rounded-full p-3 w-fit mx-auto">
                        <Key className="h-6 w-6 text-sky-700" />
                      </div>
                      <h3 className="font-bold text-gray-900 text-lg">IglooKey unlock</h3>
                      <div className="bg-gray-50 p-4 rounded-lg inline-block">
                        <QRCodeSVG value={iglooKeyUrl} size={200} level="M" />
                      </div>
                      <p className="text-sm text-gray-600 italic">
                        Scan at the padlock to open the Bluetooth unlock link
                      </p>
                    </div>
                  )}
                  {/* Access Code QR */}
                  <div className="bg-white rounded-lg p-6 text-center space-y-4">
                    <div className="bg-yellow-100 rounded-full p-3 w-fit mx-auto">
                      <Shield className="h-6 w-6 text-yellow-600" />
                    </div>
                    <h3 className="font-bold text-gray-900 text-lg">Access Code</h3>
                    {magicLinkUrl ? (
                      <>
                        <div className="bg-gray-50 p-4 rounded-lg inline-block">
                          <QRCodeSVG value={magicLinkUrl} size={200} level="H" />
                        </div>
                        <p className="text-sm text-gray-600 italic">
                          Scan this QR code with your phone camera to quickly access your PIN
                        </p>
                      </>
                    ) : (
                      <div className="flex items-center justify-center h-[200px]">
                        <Loader2 className="h-8 w-8 animate-spin text-yellow-600" />
                      </div>
                    )}
                  </div>

                  {/* Safety Video QR */}
                  <div className="bg-white rounded-lg p-6 text-center space-y-4">
                    <div className="bg-blue-100 rounded-full p-3 w-fit mx-auto">
                      <BookOpen className="h-6 w-6 text-blue-600" />
                    </div>
                    <h3 className="font-bold text-gray-900 text-lg">Safety Instructions</h3>
                    <div className="bg-gray-50 p-4 rounded-lg inline-block">
                      <QRCodeSVG value={safetyVideoUrl} size={200} level="H" />
                    </div>
                    <p className="text-sm text-gray-600 italic">
                      Scan to watch safety videos and operating instructions
                    </p>
                  </div>
                </div>

                {/* Warning Notice */}
                <div className="mt-6 p-4 bg-red-50 border border-red-200 rounded-lg">
                  <p className="text-red-800 text-sm font-semibold flex items-center gap-2">
                    <AlertCircle className="h-5 w-5" />
                    ⚠️ PRIVATE INFORMATION
                  </p>
                  <p className="text-red-700 text-sm mt-2">
                    These QR codes contain your personal rental information. Keep them secure and do not share with others.
                  </p>
                </div>
              </CardContent>
            </Card>
          </motion.div>
        )}
      </div>
    </>
  );
};

export default AccessCodesPage;