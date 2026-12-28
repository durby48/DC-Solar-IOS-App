/**
 * Shared domain types for the DC Solar KC app.
 *
 * These interfaces used to live alongside a file of bundled fake jobs, so
 * every screen that only wanted a TYPE pulled five invented customers and a
 * "Rain make-up day" into the bundle with it. That file is gone (2026-08-22):
 * there is no mock data anywhere in this app any more, and a query that comes
 * back empty now renders an empty state that says so.
 *
 * The types carry the CRM columns added by
 * `supabase/migrations/2026-08-22_crm.sql` as optionals, so anything that
 * builds a Customer by hand still compiles.
 */

import { type JobStatus } from '@/constants/theme';

export type { JobStatus };

export interface Customer {
  id: string;
  name: string;
  phone: string | null;
  email?: string | null;
  address: string | null;
  notes?: string | null;
  company: string;
  /** Contact photo in the job-photos bucket (migration 20). */
  photo_path?: string | null;
  /**
   * Soft archive (2026-08-22 CRM migration). `customers` has no DELETE policy
   * and is not getting one — jobs and finance_entries point at these rows.
   */
  archived_at?: string | null;
  /**
   * Set when a sales booking created this record for someone whose phone or
   * email matches an existing customer (2026-10-05). An admin merges or clears.
   */
  possible_duplicate_of?: string | null;
  /**
   * GENERATED column: +1XXXXXXXXXX, or null when `phone` could not be parsed
   * as a US number. Never written by the client — a wrong +1 is a text
   * message to a stranger.
   */
  phone_e164?: string | null;
  /** Set when the customer replies STOP to a DC Solar text. */
  sms_opt_out_at?: string | null;
  /**
   * The service plan they are on (2026-10-06), written when year one is
   * charged: bronze / silver / gold / custom, its yearly price in cents, and
   * the end of the 2-year minimum agreement (YYYY-MM-DD).
   */
  plan_tier?: string | null;
  plan_price_cents?: number | null;
  contract_ends_on?: string | null;
  /** Map position from the address (geocode-addresses, 2026-10-07). */
  lat?: number | null;
  lng?: number | null;
  geocode_status?: string | null;
  /** Commercial customer + panels (2026-10-12, copied from the lead at booking). */
  is_commercial?: boolean;
  panel_count?: number | null;
  /**
   * What kind of contact this row is (2026-12-09). 'customer' for everyone who
   * buys from us; 'referral_network' for networking partners (Devon's referral
   * group). Referral rows live here so texting, calling and notes work, but the
   * CRM keeps them out of the Customers lens and counts.
   */
  contact_type?: 'customer' | 'referral_network' | null;
  /** CRM tags (2026-12-28). null = automatic, '' = none. See lib/crmTags.ts. */
  tag_type?: string | null;
  tag_service?: string | null;
  /** Referral partners: the business they represent. */
  business_name?: string | null;
  /** Most recent hail ≥ 1 in within 3 mi (storm coverage, 2026-10-09). */
  last_hail_at?: string | null;
  last_hail_size?: number | null;
  last_hail_miles?: number | null;
}

/** A scheduled work day for a job (mirrors the job_schedule_dates table). */
export interface ScheduleDate {
  id: string;
  job_id: string;
  company: string;
  work_date: string; // ISO date (YYYY-MM-DD)
  start_time: string | null; // HH:MM:SS, null = time TBD
  note: string | null;
}

export interface Job {
  id: string;
  job_number: string | null;
  name: string;
  address: string | null;
  status: JobStatus;
  /** Pipeline stage (added in migration 6; may be absent pre-migration). */
  stage?: string | null;
  description: string | null;
  scheduled_for: string | null; // ISO date (YYYY-MM-DD)
  scheduled_end: string | null;
  customer_id: string | null;
  company: string;
  /** The company container (DC-26026): overhead, never a customer project. */
  is_internal?: boolean | null;
  /** 'R&R', 'Install', … or a service visit's 'Cleaning' / 'Inspection'. */
  job_type?: string | null;
  /** Service visits: when the card was charged (null = Not paid). */
  service_paid_at?: string | null;
  /** Service visits (2026-10-06): the plan sold on this booking, and its yearly price. */
  plan_tier?: string | null;
  plan_price_cents?: number | null;
  customer?: Customer | null;
}
