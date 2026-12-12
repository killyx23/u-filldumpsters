import React, { useCallback, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  MapPin,
  Truck,
  CalendarDays,
  Wrench,
  Gauge,
  Ruler,
  RotateCcw,
  Shield,
  Fuel,
  MoveHorizontal,
  AlertTriangle,
} from 'lucide-react';
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from 'recharts';
import { Button } from '@/components/ui/button';
import { ChartContainer, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart';
import { getDiyEquipmentMachineByServiceId } from '@/config/diyEquipmentMachines';

const HIGHLIGHT_ICONS = [Wrench, MapPin, CalendarDays, Truck];
const FEATURE_ICONS = [MapPin, Truck, MoveHorizontal, RotateCcw, Shield, Wrench, Gauge, Fuel];
const REACH_ICONS = [Ruler, MoveHorizontal, ArrowRight, RotateCcw];

function toEmbedUrl(videoUrl) {
  if (!videoUrl || typeof videoUrl !== 'string') return '';
  const trimmed = videoUrl.trim();
  if (!trimmed) return '';

  try {
    const url = new URL(trimmed);
    const host = url.hostname.replace(/^www\./, '');
    if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'youtube-nocookie.com') {
      const id = url.searchParams.get('v');
      if (id) return `https://www.youtube.com/embed/${id}`;
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[0] === 'embed' && parts[1]) return `https://www.youtube.com/embed/${parts[1]}`;
      if (parts[0] === 'shorts' && parts[1]) return `https://www.youtube.com/embed/${parts[1]}`;
    }
    if (host === 'youtu.be') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id) return `https://www.youtube.com/embed/${id}`;
    }
    if (host === 'vimeo.com') {
      const id = url.pathname.split('/').filter(Boolean)[0];
      if (id) return `https://player.vimeo.com/video/${id}`;
    }
  } catch {
    // Fall through — treat as direct media URL.
  }

  return trimmed;
}

function isDirectVideoFile(url) {
  return /\.(mp4|webm|ogg)(\?|$)/i.test(url || '');
}

function ForceMeter({ label, value, percent }) {
  const width = Math.max(0, Math.min(100, Number(percent) || 0));
  return (
    <div className="space-y-2">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-sm font-medium text-blue-100">{label}</span>
        <span className="text-sm font-semibold text-emerald-300 whitespace-nowrap">{value}</span>
      </div>
      <div className="h-2.5 rounded-full bg-black/40 overflow-hidden border border-white/10">
        <div
          className="h-full rounded-full bg-gradient-to-r from-amber-400 via-yellow-400 to-emerald-400"
          style={{ width: `${width}%` }}
        />
      </div>
    </div>
  );
}

function SuitabilityMeter({ label, rating, ratingLabel, body, className = '' }) {
  const filled = Math.max(0, Math.min(5, Number(rating) || 0));
  return (
    <div className={`rounded-xl border border-emerald-400/25 bg-black/20 p-4 space-y-3 ${className}`.trim()}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="font-semibold text-white text-sm">{label}</h3>
        <span className="text-[11px] font-bold tracking-wide text-amber-300 uppercase whitespace-nowrap">
          {ratingLabel} ({filled}/5)
        </span>
      </div>
      <div className="flex gap-1.5" aria-hidden="true">
        {Array.from({ length: 5 }).map((_, i) => (
          <span
            key={i}
            className={`h-2.5 flex-1 rounded-sm ${
              i < filled ? 'bg-amber-400' : 'bg-white/15'
            }`}
          />
        ))}
      </div>
      {body && <p className="text-xs text-blue-200 leading-relaxed">{body}</p>}
    </div>
  );
}

/** Compact scroll window with up/down controls so long content does not dominate the page. */
function ScrollPanel({ title, subtitle, children, maxHeightClass = 'max-h-72' }) {
  const scrollerRef = useRef(null);

  const scrollByAmount = useCallback((direction) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ top: direction * Math.max(120, el.clientHeight * 0.7), behavior: 'smooth' });
  }, []);

  return (
    <section className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl overflow-hidden">
      <div className="px-5 py-4 border-b border-emerald-400/20 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-bold text-emerald-300">{title}</h2>
          {subtitle && <p className="text-sm text-blue-200 mt-1">{subtitle}</p>}
        </div>
        <div className="flex flex-col gap-1 shrink-0">
          <button
            type="button"
            aria-label={`Scroll ${title} up`}
            onClick={() => scrollByAmount(-1)}
            className="rounded-md bg-black/35 border border-white/15 p-1.5 text-blue-100 hover:bg-black/55 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <ChevronUp className="h-4 w-4" />
          </button>
          <button
            type="button"
            aria-label={`Scroll ${title} down`}
            onClick={() => scrollByAmount(1)}
            className="rounded-md bg-black/35 border border-white/15 p-1.5 text-blue-100 hover:bg-black/55 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
          >
            <ChevronDown className="h-4 w-4" />
          </button>
        </div>
      </div>
      <div
        ref={scrollerRef}
        className={`${maxHeightClass} overflow-y-auto overscroll-contain px-5 py-4 space-y-3 scroll-smooth`}
      >
        {children}
      </div>
    </section>
  );
}

/**
 * Informational overview for a Compact Equipment machine before booking details.
 * Photos stay first; optional rich specs block (excavator) renders below.
 */
export const DiyEquipmentOverview = ({
  serviceId,
  machine: machineProp,
  onContinue,
  onBack,
}) => {
  const machine = useMemo(() => {
    if (machineProp) return machineProp;
    return getDiyEquipmentMachineByServiceId(serviceId);
  }, [machineProp, serviceId]);

  const overview = machine?.overview || {};
  const photos = Array.isArray(overview.photos) && overview.photos.length > 0
    ? overview.photos
    : machine?.image
      ? [{ url: machine.image, title: machine.title }]
      : [];
  const highlights = Array.isArray(overview.highlights) ? overview.highlights : [];
  const charts = Array.isArray(overview.charts) ? overview.charts.filter((c) => Array.isArray(c?.data) && c.data.length > 0) : [];
  const forceMeters = Array.isArray(overview.forceMeters) ? overview.forceMeters : [];
  const reachItems = Array.isArray(overview.reachItems) ? overview.reachItems : [];
  const suitability = Array.isArray(overview.suitability) ? overview.suitability : [];
  const features = Array.isArray(overview.features) ? overview.features : [];
  const specs = Array.isArray(overview.specs) ? overview.specs : [];
  const slopeGuidelines = overview.slopeGuidelines && typeof overview.slopeGuidelines === 'object'
    ? overview.slopeGuidelines
    : null;
  const chartImage = typeof overview.chartImage === 'string' ? overview.chartImage.trim() : '';
  const headline = overview.headline || '';
  const tagline = overview.tagline || '';
  const videoUrl = typeof overview.videoUrl === 'string' ? overview.videoUrl.trim() : '';
  const embedUrl = toEmbedUrl(videoUrl);
  const description = overview.description || machine?.description || '';
  const hasRichDetails =
    Boolean(headline || chartImage) ||
    forceMeters.length > 0 ||
    features.length > 0 ||
    specs.length > 0 ||
    Boolean(slopeGuidelines);

  const [photoIndex, setPhotoIndex] = useState(0);
  const safeIndex = photos.length ? Math.min(photoIndex, photos.length - 1) : 0;
  const currentPhoto = photos[safeIndex];

  if (!machine) {
    return (
      <div className="min-h-[70vh] py-12 px-4">
        <div className="max-w-3xl mx-auto text-center space-y-6">
          <p className="text-blue-200 text-lg">That equipment overview is unavailable right now.</p>
          <Button type="button" variant="ghost" onClick={onBack} className="text-blue-200 hover:text-white hover:bg-white/10">
            <ArrowLeft className="mr-2 h-4 w-4" />
            Back to equipment choices
          </Button>
        </div>
      </div>
    );
  }

  const goPrev = () => {
    if (photos.length < 2) return;
    setPhotoIndex((i) => (i === 0 ? photos.length - 1 : i - 1));
  };

  const goNext = () => {
    if (photos.length < 2) return;
    setPhotoIndex((i) => (i === photos.length - 1 ? 0 : i + 1));
  };

  return (
    <div className="min-h-[70vh] py-12 px-4">
      <div className="max-w-5xl mx-auto">
        <Button
          type="button"
          variant="ghost"
          onClick={onBack}
          className="mb-8 text-blue-200 hover:text-white hover:bg-white/10"
        >
          <ArrowLeft className="mr-2 h-4 w-4" />
          Back to equipment choices
        </Button>

        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.35 }}
          className="space-y-8"
        >
          <div className="text-center">
            <h1 className="text-3xl md:text-4xl font-bold text-white mb-3">{machine.title}</h1>
            <p className="text-blue-200 text-lg max-w-2xl mx-auto">
              Learn about this machine, then continue to booking details when you&apos;re ready.
            </p>
          </div>

          {photos.length > 0 && (
            <section className="rounded-2xl overflow-hidden border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl">
              <div className="relative w-full aspect-[1024/571] bg-black/50">
                <img
                  src={currentPhoto.url}
                  alt={currentPhoto.title || machine.title}
                  className="absolute inset-0 w-full h-full object-cover"
                />
                {photos.length > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={goPrev}
                      aria-label="Previous photo"
                      className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={goNext}
                      aria-label="Next photo"
                      className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-black/50 p-2 text-white hover:bg-black/70 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                    <div className="absolute bottom-3 left-0 right-0 flex justify-center gap-2">
                      {photos.map((photo, index) => (
                        <button
                          key={`${photo.url}-${index}`}
                          type="button"
                          aria-label={`Show photo ${index + 1}`}
                          onClick={() => setPhotoIndex(index)}
                          className={`h-2.5 w-2.5 rounded-full transition-colors ${
                            index === safeIndex ? 'bg-emerald-300' : 'bg-white/40 hover:bg-white/70'
                          }`}
                        />
                      ))}
                    </div>
                  </>
                )}
              </div>
              {currentPhoto.title && (
                <p className="px-4 py-3 text-sm text-blue-200 border-t border-emerald-400/20">
                  {currentPhoto.title}
                </p>
              )}
            </section>
          )}

          {embedUrl && (
            <section className="rounded-2xl overflow-hidden border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl">
              <div className="aspect-video bg-black/50">
                {isDirectVideoFile(embedUrl) ? (
                  <video
                    src={embedUrl}
                    controls
                    className="w-full h-full"
                    title={`${machine.title} video`}
                  >
                    Your browser does not support the video tag.
                  </video>
                ) : (
                  <iframe
                    src={embedUrl}
                    title={`${machine.title} video`}
                    className="w-full h-full"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                    allowFullScreen
                  />
                )}
              </div>
            </section>
          )}

          {hasRichDetails ? (
            <>
              <section className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl p-6 md:p-8 space-y-4">
                {headline && (
                  <h2 className="text-2xl md:text-3xl font-bold text-white tracking-tight">{headline}</h2>
                )}
                {tagline && (
                  <p className="text-lg text-amber-300 font-semibold">{tagline}</p>
                )}
                {description && (
                  <p className="text-blue-100 leading-relaxed whitespace-pre-line">{description}</p>
                )}
              </section>

              {(forceMeters.length > 0 || reachItems.length > 0 || suitability.length > 0) && (
                <section className="grid grid-cols-1 lg:grid-cols-2 gap-5 items-stretch">
                  {(forceMeters.length > 0 || reachItems.length > 0) && (
                    <div className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl p-5 md:p-6 space-y-6 h-full">
                      {forceMeters.length > 0 && (
                        <div className="space-y-4">
                          <h3 className="text-lg font-bold text-emerald-300">Hydraulic Force & Capacity</h3>
                          <div className="space-y-4">
                            {forceMeters.map((meter) => (
                              <ForceMeter
                                key={meter.label}
                                label={meter.label}
                                value={meter.value}
                                percent={meter.percent}
                              />
                            ))}
                          </div>
                        </div>
                      )}
                      {reachItems.length > 0 && (
                        <div className="space-y-3">
                          <h3 className="text-lg font-bold text-emerald-300">Reach & Rotation</h3>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                            {reachItems.map((item, index) => {
                              const Icon = REACH_ICONS[index % REACH_ICONS.length];
                              return (
                                <div
                                  key={item.label}
                                  className="rounded-xl border border-white/10 bg-black/25 p-3 flex gap-3"
                                >
                                  <span className="rounded-lg bg-amber-400/15 text-amber-300 p-2 h-fit">
                                    <Icon className="h-4 w-4" />
                                  </span>
                                  <div>
                                    <p className="text-xs text-blue-300 uppercase tracking-wide">{item.label}</p>
                                    <p className="text-sm font-semibold text-white mt-0.5">{item.value}</p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                  {suitability.length > 0 && (
                    <div className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl p-5 md:p-6 flex flex-col gap-4 h-full">
                      <h2 className="text-xl font-bold text-emerald-300">Site & Operator Suitability</h2>
                      <div className="flex flex-col gap-4 flex-1">
                        {suitability.map((item) => (
                          <SuitabilityMeter
                            key={item.label}
                            label={item.label}
                            rating={item.rating}
                            ratingLabel={item.ratingLabel}
                            body={item.body}
                            className="flex-1"
                          />
                        ))}
                      </div>
                    </div>
                  )}
                </section>
              )}

              {features.length > 0 && (
                <ScrollPanel
                  title="Standout Machine Features"
                  subtitle="Scroll to browse each feature"
                  maxHeightClass="max-h-64"
                >
                  {features.map((item, index) => {
                    const Icon = FEATURE_ICONS[index % FEATURE_ICONS.length];
                    return (
                      <div
                        key={item.title}
                        className="rounded-xl border border-emerald-400/25 bg-black/25 p-4"
                      >
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 rounded-lg bg-amber-400/15 p-2 text-amber-300">
                            <Icon className="h-5 w-5" />
                          </span>
                          <div>
                            <h3 className="font-semibold text-white mb-1">{item.title}</h3>
                            <p className="text-sm text-blue-200 leading-relaxed">{item.body}</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </ScrollPanel>
              )}

              {(specs.length > 0 || slopeGuidelines) && (
                <ScrollPanel
                  title="Technical Specifications & Force Ratings"
                  subtitle="1.6-Ton Class / 14 HP Briggs & Stratton gas configuration"
                  maxHeightClass="max-h-80"
                >
                  {specs.length > 0 && (
                    <div className="overflow-x-auto rounded-xl border border-white/10">
                      <table className="w-full text-sm">
                        <thead>
                          <tr className="bg-black/30 text-left">
                            <th className="px-4 py-3 font-semibold text-blue-100">Specification</th>
                            <th className="px-4 py-3 font-semibold text-blue-100">Rating / Measurement</th>
                          </tr>
                        </thead>
                        <tbody>
                          {specs.map((row, index) => (
                            <tr
                              key={row.label}
                              className={index % 2 === 0 ? 'bg-black/10' : 'bg-black/25'}
                            >
                              <td className="px-4 py-3 text-blue-200 align-top whitespace-nowrap">{row.label}</td>
                              <td className="px-4 py-3 text-white font-medium">{row.value}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {slopeGuidelines && (
                    <div className="rounded-xl border border-amber-400/40 bg-amber-500/10 p-4 space-y-4">
                      <div className="flex items-start gap-3">
                        <span className="rounded-lg bg-amber-400/20 p-2 text-amber-300">
                          <AlertTriangle className="h-5 w-5" />
                        </span>
                        <div>
                          <h3 className="font-bold text-amber-200">
                            {slopeGuidelines.title || 'Slope & Stability Guidelines'}
                          </h3>
                          <p className="text-xs text-amber-100/80 mt-1 uppercase tracking-wide font-semibold">
                            Important clause
                          </p>
                        </div>
                      </div>

                      {Array.isArray(slopeGuidelines.keyLimits) && slopeGuidelines.keyLimits.length > 0 && (
                        <div>
                          <h4 className="text-sm font-semibold text-white mb-2">Key Limits</h4>
                          <ul className="space-y-1.5 text-sm text-blue-100 list-disc pl-5">
                            {slopeGuidelines.keyLimits.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {Array.isArray(slopeGuidelines.safetyTips) && slopeGuidelines.safetyTips.length > 0 && (
                        <div>
                          <h4 className="text-sm font-semibold text-white mb-2">Quick Safety Tips</h4>
                          <ul className="space-y-1.5 text-sm text-blue-100 list-disc pl-5">
                            {slopeGuidelines.safetyTips.map((line) => (
                              <li key={line}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {slopeGuidelines.rentalNote && (
                        <p className="text-sm text-amber-100 leading-relaxed border-t border-amber-400/30 pt-3 font-medium">
                          <span className="font-bold text-amber-200">Rental Note: </span>
                          {slopeGuidelines.rentalNote}
                        </p>
                      )}
                    </div>
                  )}
                </ScrollPanel>
              )}
            </>
          ) : (
            <>
              {description && (
                <section className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-xl p-6 md:p-8">
                  <h2 className="text-xl font-bold text-emerald-300 mb-3">About this equipment</h2>
                  <p className="text-blue-100 leading-relaxed whitespace-pre-line">{description}</p>
                </section>
              )}

              {highlights.length > 0 && (
                <section className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {highlights.map((item, index) => {
                    const Icon = HIGHLIGHT_ICONS[index % HIGHLIGHT_ICONS.length];
                    return (
                      <div
                        key={`${item.title}-${index}`}
                        className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-lg p-5"
                      >
                        <div className="flex items-start gap-3">
                          <span className="mt-0.5 rounded-lg bg-emerald-400/20 p-2 text-emerald-300">
                            <Icon className="h-5 w-5" />
                          </span>
                          <div>
                            <h3 className="font-semibold text-white mb-1">{item.title}</h3>
                            <p className="text-sm text-blue-200 leading-relaxed">{item.body}</p>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </section>
              )}
            </>
          )}

          {charts.length > 0 && (
            <section className="space-y-4">
              <h2 className="text-xl font-bold text-emerald-300">At a glance</h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {charts.map((chart, index) => {
                  const dataKey = chart.dataKey || 'value';
                  const labelKey = chart.labelKey || 'name';
                  const chartConfig = {
                    [dataKey]: {
                      label: chart.seriesLabel || chart.title || 'Value',
                      color: 'hsl(160 84% 39%)',
                    },
                  };
                  return (
                    <div
                      key={`${chart.title}-${index}`}
                      className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-400/10 via-blue-900 to-indigo-900 shadow-lg p-5"
                    >
                      {chart.title && (
                        <h3 className="font-semibold text-white mb-1">{chart.title}</h3>
                      )}
                      {chart.description && (
                        <p className="text-sm text-blue-200 mb-4">{chart.description}</p>
                      )}
                      <ChartContainer config={chartConfig} className="h-56 w-full">
                        <BarChart data={chart.data} accessibilityLayer>
                          <CartesianGrid vertical={false} strokeDasharray="3 3" />
                          <XAxis
                            dataKey={labelKey}
                            tickLine={false}
                            axisLine={false}
                            tickMargin={8}
                            tick={{ fill: '#bfdbfe', fontSize: 12 }}
                          />
                          <YAxis
                            tickLine={false}
                            axisLine={false}
                            tickMargin={8}
                            tick={{ fill: '#bfdbfe', fontSize: 12 }}
                          />
                          <ChartTooltip content={<ChartTooltipContent />} />
                          <Bar dataKey={dataKey} fill={`var(--color-${dataKey})`} radius={6} />
                        </BarChart>
                      </ChartContainer>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          <div className="flex flex-col sm:flex-row gap-3 sm:justify-between sm:items-center pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={onBack}
              className="text-blue-200 hover:text-white hover:bg-white/10 order-2 sm:order-1"
            >
              <ArrowLeft className="mr-2 h-4 w-4" />
              Choose a different machine
            </Button>
            <Button
              type="button"
              onClick={onContinue}
              className="order-1 sm:order-2 bg-gradient-to-r from-emerald-400 to-teal-500 hover:from-emerald-500 hover:to-teal-600 text-white font-semibold px-6 py-6 text-base"
            >
              Continue to booking details
              <ArrowRight className="ml-2 h-5 w-5" />
            </Button>
          </div>
        </motion.div>
      </div>
    </div>
  );
};
