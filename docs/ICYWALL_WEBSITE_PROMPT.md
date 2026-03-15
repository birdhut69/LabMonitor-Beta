# ICYWALL — Professional Company Website Build Prompt

> **Use this prompt with an AI coding agent (Copilot, Cursor, Bolt, v0, etc.) or hand it to a developer. It contains every detail needed to build, style, and deploy the ICYWALL website on Vercel.**

---

## PROMPT START

---

Build me a **complete, production-ready company website** for **ICYWALL** — a technology company that builds smart software products for educational institutions. The website will be deployed on **Vercel**.

---

### 1. TECH STACK & PROJECT SETUP

| Layer | Technology |
|---|---|
| Framework | **Next.js 14+ (App Router)** with TypeScript |
| Styling | **Tailwind CSS v3** with custom design tokens |
| Animations | **Framer Motion** for scroll reveals, page transitions, hover effects, micro-interactions |
| Icons | **Lucide React** (consistent, clean line icons) |
| Fonts | Import from Google Fonts — **Inter** (body) + **Instrument Serif** or **Playfair Display** (accent headings) |
| Deployment | **Vercel** (add `vercel.json` with proper caching headers for static assets) |
| SEO | Next.js `metadata` API, Open Graph images, `robots.txt`, `sitemap.xml` auto-generation |
| Analytics | Slot for **Vercel Analytics** or **Google Analytics 4** (environment variable driven) |
| Contact Form | Server action or API route → forward to email (use **Resend** or **Nodemailer** — env var for SMTP) |
| Performance | Target **100 Lighthouse score** — lazy load images, use `next/image`, code-split per route |

**Project structure:**
```
icywall-website/
├── app/
│   ├── layout.tsx           # Root layout, fonts, metadata
│   ├── page.tsx             # Homepage
│   ├── about/page.tsx
│   ├── products/
│   │   ├── page.tsx         # Products overview
│   │   ├── lockstep/page.tsx
│   │   ├── campushub/page.tsx
│   │   └── canteenx/page.tsx
│   ├── contact/page.tsx
│   └── privacy/page.tsx
├── components/
│   ├── layout/              # Navbar, Footer, MobileMenu
│   ├── home/                # Hero, ProductShowcase, Stats, Testimonials, CTA
│   ├── products/            # ProductHero, FeatureGrid, Screenshot, ComparisonTable
│   ├── about/               # Story, Team, Values, Timeline
│   ├── contact/             # ContactForm, Map, Info
│   └── ui/                  # Button, Card, Badge, SectionHeading, AnimatedCounter, GlowCard
├── lib/
│   ├── constants.ts         # Company info, product data, team data
│   └── utils.ts             # cn() helper, animation variants
├── public/
│   ├── images/              # Product screenshots, team photos, og-image.png
│   └── logo/                # icywall-logo.svg, icywall-icon.svg, favicon.ico
├── styles/
│   └── globals.css          # Tailwind directives, custom utilities, scrollbar styles
├── tailwind.config.ts
├── next.config.js
├── vercel.json
└── package.json
```

---

### 2. DESIGN SYSTEM — "Corporate Premium"

**This must NOT look like a template.** Achieve a bespoke, hand-crafted feel through these details:

#### Color Palette
```
--brand-navy:      #0A1628      ← Primary background (hero, footer)
--brand-deep:      #0F2039      ← Section alternating background
--brand-slate:     #1A2D4A      ← Card backgrounds
--brand-ice:       #00C2FF      ← Primary accent (CTAs, links, highlights) — the "icy" in ICYWALL
--brand-ice-light: #7DE5FF      ← Hover state, secondary accent
--brand-frost:     #E0F7FF      ← Subtle tints, badge backgrounds on dark
--brand-white:     #F8FAFC      ← Light section backgrounds
--brand-gray:      #94A3B8      ← Body text on dark backgrounds
--text-primary:    #0F172A      ← Headings on light backgrounds
--text-body:       #475569      ← Body text on light backgrounds
--success:         #10B981      ← Status indicators
--gradient-hero:   linear-gradient(135deg, #0A1628 0%, #0F2039 50%, #132E50 100%)
```

#### Typography Scale
- **Hero headline:** 64–80px, font-weight 700, Instrument Serif/Playfair Display, letter-spacing -0.03em
- **Section headings:** 40–48px, font-weight 700, Inter, letter-spacing -0.02em
- **Subheadings:** 20–24px, font-weight 500, Inter
- **Body:** 16–18px, font-weight 400, Inter, line-height 1.7
- **Captions/labels:** 13–14px, font-weight 600, Inter, uppercase, letter-spacing 0.08em, `--brand-ice` color

#### Visual Language
- **Subtle grid pattern overlay** on dark hero sections (CSS background-image with tiny dots at 5% opacity)
- **Glassmorphism cards** on dark sections: `bg-white/5 backdrop-blur-xl border border-white/10`
- **Accent glow:** Soft `--brand-ice` glow behind key elements (box-shadow: `0 0 80px rgba(0,194,255,0.15)`)
- **Section transitions:** Alternating dark navy → light white → dark navy for visual rhythm
- **Generous whitespace:** 120px+ vertical padding between sections, 80px+ on mobile
- **No generic stock illustrations.** Use abstract geometric shapes, subtle mesh gradients, or product screenshots only
- **Hover effects on every interactive element** — scale, color shift, glow — all `duration-300 ease-out`
- **Custom cursor or scroll indicator** on hero section (subtle, optional polish)

#### Animation Principles (Framer Motion)
```typescript
// Reusable animation variants in lib/utils.ts
export const fadeInUp = {
  hidden: { opacity: 0, y: 30 },
  visible: { opacity: 1, y: 0, transition: { duration: 0.6, ease: [0.22, 1, 0.36, 1] } }
};

export const staggerContainer = {
  hidden: {},
  visible: { transition: { staggerChildren: 0.1, delayChildren: 0.1 } }
};

export const scaleIn = {
  hidden: { opacity: 0, scale: 0.95 },
  visible: { opacity: 1, scale: 1, transition: { duration: 0.5, ease: "easeOut" } }
};
```
- Every section enters the viewport with `fadeInUp` using `whileInView` + `viewport={{ once: true, margin: "-50px" }}`
- Product cards: `whileHover={{ y: -8, transition: { duration: 0.3 } }}` with shadow escalation
- Stats numbers: **Animated counters** that count up when they scroll into view
- Page transitions: `AnimatePresence` with opacity + subtle y-shift between routes
- **NO excessive animation.** Every motion must feel intentional and premium, not playful.

---

### 3. PAGE-BY-PAGE SPECIFICATIONS

---

#### 3A. HOMEPAGE (`/`)

**Hero Section** — Full viewport height, dark navy gradient background with subtle grid pattern overlay.

Layout:
```
[Left side - 55%]                          [Right side - 45%]
ICYWALL label (small, ice-blue,            Abstract 3D visual or
uppercase tracking-widest)                 floating product mockups
                                           with subtle parallax
"Building Intelligent                      on mouse move
 Software for Modern
 Campuses"

Body text: "We design purpose-built
technology products that transform
how educational institutions operate —
from lab management to campus life
to daily operations."

[Primary CTA: "Explore Our Products" →]
[Secondary CTA: "Contact Us" (ghost button)]

Scroll indicator at bottom (animated chevron)
```

**Trust Bar** — Immediately below hero. Light background strip.
- "Trusted by 50+ educational institutions" (or adjust the number)
- Animated subtle left-scroll of institution logos/names (use placeholder slots if no logos yet)
- Very subtle, not distracting

**Products Showcase Section** — White/light background, left-aligned section label.
```
Section label: "OUR PRODUCTS" (ice-blue, uppercase, small)
Heading: "Three Products. One Mission."
Subheading: "Every product we build solves a real problem faced by institutions every day."

[3 Product Cards in a row — each card:]
┌─────────────────────────────┐
│  [Product icon/illustration] │
│  LOCKSTEP                    │
│  "Lab Management System"     │
│                              │
│  2-line description          │
│                              │
│  ● Feature bullet            │
│  ● Feature bullet            │
│  ● Feature bullet            │
│                              │
│  [Learn More →]              │
└─────────────────────────────┘

Cards should have: subtle border, hover lift, ice-blue accent line on top
On mobile: stack vertically
```

**Product details for the cards:**

**1. Icywall LockStep**
- Tagline: "Lab Management System"
- Description: "Monitor, control, and broadcast across 100+ lab devices in real-time. Built for institutions that demand reliability at scale."
- Key features:
  - Real-time screen monitoring and remote control
  - Teacher-to-student screen broadcasting with live chat
  - Automated device health tracking and alerts
  - Exam mode lockdown with anti-tamper protection
  - Cross-platform: Windows, macOS, and Linux agents
  - Scales to 150+ concurrent connections with sub-second latency

**2. Icywall CampusHub**
- Tagline: "Campus Life Platform"
- Description: "A gamified mobile platform that turns campus participation into rewards. Students earn credits by engaging, competing, and excelling."
- Key features:
  - Event discovery, registration, and coordinator signup
  - Gamified credit points system — earn by participating, winning, scoring high, solving daily challenges
  - Live leaderboards and achievement badges
  - Credit redemption marketplace for prizes and perks
  - Push notifications for upcoming events and challenges
  - Analytics dashboard for administrators to track engagement

**3. Icywall CanteenX**
- Tagline: "Smart Canteen Platform"  
- Description: "Digitize your campus canteen — from ordering to payment to loyalty rewards. No more queues, no more chaos."
- Key features:
  - Mobile food ordering with real-time menu management
  - Token-based digital payment system
  - Loyalty points that accumulate with every purchase
  - Points redemption for free food items and combos
  - Order status tracking and pickup notifications
  - Admin dashboard with sales analytics and inventory tracking

**Impact Stats Section** — Dark navy background with ice-blue accent numbers.
```
Layout: 4 stats in a row, each with animated counter

[269+]              [50+]               [3]                [99.9%]
Devices Managed     Institutions        Products           Uptime SLA
```
Numbers should **count up from 0** when section scrolls into view. Use Framer Motion + a counter hook.

**Why ICYWALL Section** — Alternating feature blocks (text left / visual right, then flip).
```
Heading: "Why Institutions Choose Us"

Block 1: "Built for Scale, Not for Demos"
→ Our products handle real-world load — 100+ concurrent devices, thousands of daily orders, campus-wide event management. We engineer for production from day one.

Block 2: "Privacy-First Architecture"  
→ Student data stays within your institution's infrastructure. No third-party tracking, no cloud dependency unless you choose it. Self-hosted or managed — your call.

Block 3: "One Vendor, Complete Ecosystem"
→ LockStep, CampusHub, and CanteenX work independently or together. Unified admin experience, single support channel, integrated analytics.
```

**CTA Section** — Full-width dark section with gradient.
```
"Ready to Modernize Your Campus?"
"Talk to our team about which ICYWALL products fit your institution."
[Schedule a Demo →]   [View Documentation]
```

---

#### 3B. ABOUT PAGE (`/about`)

**Hero:** "We Build What Campuses Actually Need"
- Subtext: "ICYWALL was founded with a simple belief — educational institutions deserve software that's as thoughtful and robust as the ones built for enterprises."

**Our Story Timeline** — Vertical timeline with Framer Motion staggered reveal:
```
2024 → Founded ICYWALL with a focus on campus technology
2025 → Launched LockStep — deployed across 50+ labs  
2025 → CampusHub beta — gamified campus engagement
2026 → CanteenX launch — completing the campus ecosystem
2026 → 269+ devices managed, growing every month
```
(Adjust dates/milestones as needed)

**Our Values** — 3-column grid:
1. **Engineering Rigor** — "We don't ship MVPs to production. Every product is load-tested, security-audited, and built to run 24/7."
2. **Student-Centric** — "Students don't read manuals. Our interfaces are intuitive, fast, and designed for the way people actually use technology."
3. **Institutional Trust** — "Data sovereignty, uptime SLAs, and transparent pricing. We earn trust through action, not slide decks."

**Team Section** (placeholder-ready):
```
"The People Behind the Wall"
[Photo] Abhay Jadhav — Co-Founder & Lead Engineer
[Photo] Vishakha Sarode — Co-Founder
[Photo] Aarti Kulkarni — Co-Founder  
[Photo] Vaishnavi Burande — Co-Founder
```
Use placeholder avatar shapes (subtle gradient circles with initials) if no photos. Each card has name, role, and optionally a one-liner.

---

#### 3C. INDIVIDUAL PRODUCT PAGES (`/products/lockstep`, `/products/campushub`, `/products/canteenx`)

Each product page follows this template:

**Product Hero:**
- Product name + tagline
- 2-3 sentence description
- Primary CTA: "Request a Demo" / "Get Started"
- Right side: Product screenshot/mockup (use placeholder with branded gradient + wireframe overlay if no real screenshots)

**Feature Grid:**
- 6 features in 2×3 grid (3×2 on mobile)
- Each: icon + title + 1-line description
- Subtle card style with hover effect

**How It Works:**
- 3-step visual flow (numbered, connected with a subtle line/arrow)
- Step 1 → Step 2 → Step 3

**LockStep "How It Works":**
1. **Deploy Agents** — Install the lightweight agent on lab machines (Windows/macOS/Linux)
2. **Monitor & Control** — View live screens, send commands, manage devices from the admin dashboard
3. **Broadcast & Secure** — Stream your screen to students, lock down devices for exams

**CampusHub "How It Works":**
1. **Create Events** — Administrators post events, competitions, and daily challenges
2. **Students Engage** — Participate, coordinate, win — earn credits for every action
3. **Redeem Rewards** — Climb the leaderboard, unlock badges, redeem credits for real prizes

**CanteenX "How It Works":**
1. **Browse & Order** — Students browse the live menu and place orders from their phone
2. **Pay with Tokens** — Secure digital token payment — no cash, no cards, no friction
3. **Earn & Redeem** — Collect loyalty points on every purchase, redeem for free items

**Technical Specifications** (collapsed/expandable, for technical buyers):
- Architecture overview (1-2 lines)
- Platform support
- Scalability metrics
- Security features

**CTA at bottom:** "See how [Product] can work for your institution" → Contact page

---

#### 3D. CONTACT PAGE (`/contact`)

**Layout:** Left side = contact form, right side = company info + map placeholder.

**Contact Form fields:**
- Name (required)
- Institution Name (required)
- Email (required)
- Phone (optional)
- Interested In: [Dropdown — LockStep / CampusHub / CanteenX / All Products / Other]
- Message (textarea, required)
- Submit button with loading state

**Right side:**
- Email: hello@icywall.in (or placeholder)
- Location: Pune, Maharashtra, India (or adjust)
- Social links: LinkedIn, Twitter/X, GitHub (placeholder URLs)
- Small embedded map or stylized location graphic

**Form submission:** Next.js server action → send email via Resend API (or catch-all API route). Show success toast with Framer Motion animation. Include basic validation with helpful error messages.

---

#### 3E. PRIVACY POLICY (`/privacy`)

Standard privacy policy page. Clean typography, full-width content. Include:
- Data collection practices
- How data is used
- Third-party services
- Student data protection commitments
- Contact for privacy inquiries
- Last updated date

---

### 4. GLOBAL COMPONENTS

**Navbar:**
- Sticky, transparent on hero → solid on scroll (with backdrop-blur transition)
- Logo on left: "ICYWALL" text mark (bold, tracked) or logo SVG
- Links: Products (with dropdown showing 3 products), About, Contact
- Mobile: Hamburger → full-screen overlay menu with staggered link animation
- Active link indicator: ice-blue underline with `layoutId` animation (Framer Motion)

**Footer:**
- Dark navy (#0A1628), generous padding
- 4 columns: Company (About, Careers, Blog placeholder), Products (LockStep, CampusHub, CanteenX), Resources (Documentation, API, Status placeholder), Legal (Privacy, Terms placeholder)
- Bottom bar: "© 2026 ICYWALL. All rights reserved." + social icons
- Subtle separator line with ice-blue gradient

**Shared UI Components:**
- `SectionHeading` — ice-blue label + heading + optional subheading, consistent across all sections
- `GlowCard` — card with hover glow effect matching brand-ice
- `AnimatedCounter` — counts up number when in viewport
- `Button` — primary (filled ice-blue), secondary (ghost/outline), sizes sm/md/lg
- `Badge` — small tag component for "New", "Popular", "Beta"
- `PageTransition` — wrap each page in AnimatePresence for smooth route transitions

---

### 5. RESPONSIVE BREAKPOINTS

| Breakpoint | Behavior |
|---|---|
| `≥1280px` | Full desktop layout, max-w-7xl centered |
| `1024–1279px` | Slight compression, 3-col → 2-col grids where needed |
| `768–1023px` | Tablet: 2-col layouts, smaller headings, mobile nav |
| `<768px` | Mobile: single column, hamburger menu, stacked sections, reduced padding (60px vertical) |

Test every section at 375px (iPhone SE) and 1440px (standard desktop).

---

### 6. SEO & META

```typescript
// app/layout.tsx metadata
export const metadata = {
  metadataBase: new URL('https://icywall.in'), // or actual domain
  title: {
    default: 'ICYWALL — Intelligent Software for Modern Campuses',
    template: '%s | ICYWALL'
  },
  description: 'ICYWALL builds purpose-driven technology for educational institutions — lab management, campus engagement, and canteen digitization.',
  keywords: ['lab management', 'campus software', 'canteen ordering', 'educational technology', 'LockStep', 'CampusHub', 'CanteenX', 'ICYWALL'],
  openGraph: {
    title: 'ICYWALL — Intelligent Software for Modern Campuses',
    description: 'Three products. One mission. Transforming how campuses operate.',
    url: 'https://icywall.in',
    siteName: 'ICYWALL',
    images: [{ url: '/og-image.png', width: 1200, height: 630 }],
    locale: 'en_US',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'ICYWALL',
    description: 'Intelligent software for modern campuses',
    images: ['/og-image.png'],
  },
  robots: { index: true, follow: true },
};
```

Each product page and the about page should have unique `title` and `description` metadata.

---

### 7. PERFORMANCE REQUIREMENTS

- **Lighthouse:** 95+ on all four metrics (Performance, Accessibility, Best Practices, SEO)
- **Core Web Vitals:** LCP < 2.5s, FID < 100ms, CLS < 0.1
- Use `next/image` with proper `width`, `height`, `sizes`, and `priority` on hero images
- Lazy load all below-fold images and heavy components
- Minimize client-side JavaScript — use Server Components by default, `"use client"` only where needed (animations, form, interactive elements)
- Enable Tailwind CSS purge (default in v3+)
- Add `<link rel="preload">` for critical fonts

---

### 8. DEPLOYMENT CHECKLIST

- [ ] `vercel.json` with caching headers for `/images/*` and `/logo/*`
- [ ] Environment variables: `RESEND_API_KEY`, `CONTACT_EMAIL`, `NEXT_PUBLIC_GA_ID`
- [ ] OG image generated (1200×630, branded)
- [ ] Favicon set (ICO + Apple touch icon + manifest)
- [ ] 404 page with branded design and "Go Home" button
- [ ] Loading states for form submission
- [ ] Console clean — no warnings, no errors
- [ ] All links work (no dead hrefs)
- [ ] Mobile hamburger menu tested and working
- [ ] Reduced motion: respect `prefers-reduced-motion` — disable animations for accessibility

---

### 9. WHAT TO AVOID

These are non-negotiable constraints:

1. **NO generic hero illustrations** (the wavy blob SVGs, the isometric people illustrations — they scream "template")
2. **NO over-animation** — every motion must have purpose. If removing an animation doesn't hurt the experience, remove it.
3. **NO template color schemes** — stick strictly to the navy/ice-blue palette defined above
4. **NO lorem ipsum anywhere** — every piece of text must be real copy as specified above
5. **NO float or absolute-position hacks** — use CSS Grid and Flexbox exclusively
6. **NO inline styles** — Tailwind classes or CSS modules only
7. **NO cookie-cutter section ordering** — the layout rhythm (dark → light → dark) and generous spacing should make this feel architected, not assembled
8. **NO excessive border-radius on large cards** — max `rounded-xl` (12px). Hero elements can use `rounded-2xl`.
9. **NO gradient text overuse** — use it once (hero heading or a single accent), not everywhere

---

### 10. SUMMARY

Build a **Next.js 14+** website for **ICYWALL** with:
- 6 pages: Home, About, Products (overview + 3 individual), Contact, Privacy
- Corporate premium dark design with navy + ice-blue accents
- Framer Motion animations (scroll reveals, counters, page transitions, hover effects)
- Tailwind CSS with a custom design system
- Working contact form with server-side email delivery
- Full SEO metadata, Open Graph, sitemap
- Responsive from 375px to 1440px+
- Deployed on Vercel
- Production-quality code — no shortcuts, no placeholders, no template smell

The end result should look like it was designed by a senior UI designer and built by a senior frontend engineer — not generated by a template builder.

---

## PROMPT END
