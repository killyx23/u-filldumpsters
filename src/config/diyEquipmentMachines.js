/**
 * Compact Equipment Rental machine picker (homepage service id 5 → choose machine).
 * Service 5 = Mini Excavator; service 8 = Mini Telescoping Loader 3 in 1.
 *
 * Overview content (photos, video, highlights, charts) lives on each machine so
 * the equipment overview page can grow without changing booking flow code.
 * Leave videoUrl / charts empty to hide those sections until content is ready.
 */

import { siteImages } from '@/config/siteImages';

export const DIY_HOMEPAGE_SERVICE_ID = 5;

export const DIY_EQUIPMENT_MACHINES = [
  {
    serviceId: 5,
    title: 'Mini Excavator',
    description:
      'Compact excavator for digging, trenching, grading, and small excavation projects.',
    image: siteImages.miniExcavator,
    overview: {
      photos: [
        { url: siteImages.miniExcavatorOverview, title: 'Mini Excavator on the job' },
        { url: siteImages.miniExcavatorOverviewAlt, title: 'Mini Excavator' },
        { url: siteImages.miniExcavatorOverviewJobs, title: 'Mini Excavator job site collage' },
      ],
      /** Optional YouTube/Vimeo embed URL or direct video file path. Omit or leave empty to hide. */
      videoUrl: '',
      headline: '1.6-Ton Enclosed-Cab Mini Excavator',
      tagline: 'Compact Power. Precision Control. Built for Tight Spaces.',
      description:
        'Designed to deliver heavy-duty excavation power in residential yards, tight alleyways, and commercial job sites, our 1.6-Ton Enclosed-Cab Mini Excavator bridges the gap between manual labor and full-sized machinery. Weighing approximately 3,525 lbs (1.6 metric tons), this machine is light enough to transport easily while packing the hydraulic breakout force needed to dig through tough soil, pull stubborn roots, and trench deep utility lines.\n\nWhether you are a homeowner tackling a major backyard renovation or a contractor working on a precision site prep, this excavator offers an intuitive, climate-protected cab and versatile hydraulic controls that keep you productive in any weather. Same-day or multi-day rentals available. Pickup location is in South Saratoga Springs — you pick up and return, or we have delivery available.',
      chartImage: siteImages.miniExcavatorSpecsChart,
      /** Rich layout uses features scroll panel; keep highlights empty to avoid duplicate grids. */
      highlights: [],
      forceMeters: [
        { label: 'Bucket Breakout Force', value: '2,025 lbf (9.0 kN)', percent: 80 },
        { label: 'Arm / Crowd Force', value: '1,350 lbf (6.0 kN)', percent: 50 },
        { label: 'Operating Weight', value: '3,300 lbs (1.6-Ton Class)', percent: 90 },
        { label: 'Engine Power', value: '14 HP Gas (Briggs & Stratton)', percent: 40 },
      ],
      reachItems: [
        { label: 'Max Digging Depth', value: '6 ft 1 in (73″)' },
        { label: 'Max Ground Reach', value: '10 ft 8 in (128″)' },
        { label: 'Max Dump Height', value: '7 ft 3 in (87″)' },
        { label: 'Rotation & Swing', value: '360° house · 55° L / 50° R boom' },
      ],
      suitability: [
        {
          label: 'Turf & Lawn Impact',
          rating: 3,
          ratingLabel: 'MEDIUM',
          body: 'Rubber tracks help prevent ruts; avoid sharp pivots on soft grass.',
        },
        {
          label: 'Operator Skill Level',
          rating: 2,
          ratingLabel: 'BEGINNER–INTERMEDIATE',
          body: 'Intuitive dual-joystick controls; easy to learn.',
        },
        {
          label: 'Tight-Access Maneuverability',
          rating: 5,
          ratingLabel: 'HIGH',
          body: 'Fits through standard yard gates (~40 in wide).',
        },
      ],
      /** Deduped highlight + feature cards for the scroll panel (shown once each). */
      features: [
        {
          title: 'Fits yard gates',
          body: 'About 37–41 inches wide — built for standard residential gate access.',
        },
        {
          title: 'Pickup or delivery',
          body: 'Pick up in South Saratoga Springs and return yourself, or choose delivery when you book.',
        },
        {
          title: 'Independent Swing Boom (Offset Digging)',
          body: 'Boom pivots independently left and right so you can dig flush against foundations, fences, retaining walls, and curbs without repositioning the whole machine or hitting obstacles with the cab.',
        },
        {
          title: '360° Continuous House Rotation',
          body: 'Dig in front and swing fully around to dump into a U-Fill Dumpsters roll-off or haul truck behind you—faster cycles and less track movement on the lawn.',
        },
        {
          title: 'All-Weather Enclosed Cab',
          body: 'Full-glass enclosed cab for dust, wind, rain, and sun protection, with 360° visibility, ergonomic pilot-style controls, and a comfortable seat.',
        },
        {
          title: 'Hydraulic Backfill / Dozer Blade',
          body: 'Front steel blade anchors the machine while digging deep trenches, then grades, pushes, levels, and backfills when the job is done.',
        },
        {
          title: 'Auxiliary Hydraulic Lines',
          body: 'Pre-plumbed boom auxiliaries for quick-connect powered attachments like hydraulic augers, thumbs, and breakers.',
        },
        {
          title: '14 HP Briggs & Stratton Gas Engine',
          body: 'Commercial-grade air-cooled gas engine with electric-key starting and regular unleaded fuel—no diesel cans, DEF, or glow plugs.',
        },
      ],
      specs: [
        { label: 'Operating Weight', value: '~3,100 – 3,525 lbs (1.6-Ton Class)' },
        { label: 'Engine Model & Power', value: 'Briggs & Stratton Commercial Gas — 14 HP (Air-Cooled, Electric Start)' },
        { label: 'Fuel Type', value: 'Regular Unleaded Gasoline' },
        { label: 'Max Digging Depth', value: '~5 ft 6 in – 6 ft 8 in (66 – 80 inches)' },
        { label: 'Max Digging Reach (Ground Level)', value: '~9 ft 10 in – 11 ft 6 in (118 – 138 inches)' },
        { label: 'Max Dumping Height', value: '~6 ft 8 in – 7 ft 10 in (80 – 94 inches)' },
        { label: 'Bucket Breakout Force', value: '~1,800 – 2,250 lbf (8.0 – 10.0 kN)' },
        { label: 'Arm / Crowd Force', value: '~1,200 – 1,500 lbf (5.3 – 6.7 kN)' },
        { label: 'House Swing Rotation', value: '360° Continuous (~8 – 9 RPM)' },
        { label: 'Boom Swing Angle (Left / Right)', value: '~53° Left / ~40°–50° Right' },
        { label: 'Machine Width', value: '~37 – 41 inches (Fits through standard yard gates)' },
        { label: 'Travel Speed', value: '~0.8 – 1.5 mph (Rubber Crawler Tracks)' },
      ],
      slopeGuidelines: {
        title: 'Slope & Stability Guidelines (1.6-Ton Mini Excavator)',
        keyLimits: [
          'Max Climbing Angle: Up to 35° (70% grade) for straight up-and-down travel only, like driving up trailer ramps.',
          'Continuous Operating Slope: Keep working angles under 15° to keep the gas engine properly lubricated and maintain balance.',
          'Side-Slope Limits: Avoid driving across slopes steeper than 10°, and only dig on ground flatter than 5°.',
        ],
        safetyTips: [
          'Go Straight: Always drive straight up or down hills—never turn sideways on an incline.',
          'Stay Low: Keep the bucket low to the ground when moving, and drop the dozer blade on the downhill side for extra stability.',
          'Dig Over the Tracks: Always dig straight over the front or back of the tracks rather than swinging heavy loads out over the side.',
        ],
        rentalNote:
          'Renter is responsible for operating the machine safely within these slope limits. Tip-overs or engine damage caused by operating on steep inclines are not covered under standard rental protection.',
      },
      charts: [],
    },
  },
  {
    serviceId: 8,
    title: 'Mini Telescoping Loader 3 in 1',
    description:
      'Compact telescoping loader for lifting, loading, and backyard material moving.',
    image: siteImages.miniTelescopingLoader,
    overview: {
      photos: [
        { url: siteImages.miniTelescopingLoader, title: 'Mini Telescoping Loader 3 in 1' },
      ],
      videoUrl: '',
      description:
        'Compact telescoping loader for backyard lifting, loading, and material moving. Fits through gates and tight spaces so you can move heavy materials without the strain of hand labor. Same-day or multi-day rentals available. Pickup location is in South Saratoga Springs — you pick up and return, or we have delivery available.',
      highlights: [
        {
          title: 'Lift & load',
          body: 'Great for lifting, loading, and moving materials around landscaping and backyard projects.',
        },
        {
          title: 'Gates & narrow spaces',
          body: 'Compact design fits through gates and tight access where larger machines cannot go.',
        },
        {
          title: 'Flexible rental length',
          body: 'Same-day or multi-day rentals available so you can match the job timeline.',
        },
        {
          title: 'Pickup or delivery',
          body: 'Pick up in South Saratoga Springs and return yourself, or choose delivery when you book.',
        },
      ],
      charts: [],
    },
  },
];

export const DIY_MACHINE_SERVICE_IDS = DIY_EQUIPMENT_MACHINES.map((m) => m.serviceId);

/** @param {number|string|null|undefined} serviceId */
export function isDiyHomepageService(serviceId) {
  return Number(serviceId) === DIY_HOMEPAGE_SERVICE_ID;
}

/** @param {number|string|null|undefined} serviceId */
export function isDiyMachineService(serviceId) {
  return DIY_MACHINE_SERVICE_IDS.includes(Number(serviceId));
}

/** @param {number|string|null|undefined} serviceId */
export function getDiyEquipmentMachineByServiceId(serviceId) {
  const id = Number(serviceId);
  if (!Number.isFinite(id)) return null;
  return DIY_EQUIPMENT_MACHINES.find((m) => m.serviceId === id) || null;
}

/** Homepage catalog still shows this label for service id 5. */
export const DIY_HOMEPAGE_DISPLAY_NAME = 'Compact Equipment Rental';

export const DIY_HOMEPAGE_DESCRIPTION =
  'Strong machinery for digging, trenching, grading, and small excavation projects. Same-day or multi-day rentals available. (Pick up location is in South Saratoga Springs.)';

export const DIY_HOMEPAGE_PICKUP_FEATURE =
  'You pick up and you return or we have delivery available';
