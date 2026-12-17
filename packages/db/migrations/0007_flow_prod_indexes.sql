-- Production D1 query indexes for Flow, Auth, Sessions & Telegram Cron (`[THAW]`)
-- Safe and idempotent across local and remote D1 (`the-ants-v2-db`).

CREATE INDEX IF NOT EXISTS `idx_notification_queue_due`
  ON `notification_queue` (`status`, `scheduled_for_iso`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_notification_queue_user_source`
  ON `notification_queue` (`user_id`, `source_type`, `source_id`, `status`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_timetable_events_user_date`
  ON `timetable_events` (`user_id`, `date_iso`, `start_minutes`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_tasks_user_done_priority`
  ON `tasks` (`user_id`, `done`, `priority`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_pomodoro_sessions_user_started`
  ON `pomodoro_sessions` (`user_id`, `started_at_iso`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_profiles_telegram_code`
  ON `profiles` (`telegram_verification_code`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_session_expires`
  ON `session` (`expires_at`);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_verification_identifier_expires`
  ON `verification` (`identifier`, `expires_at`);
