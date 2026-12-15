-- 行事曆加「不聚會」：no_service = 1 代表這個主日停止聚會，不排班、不檢查（issue #290）。
ALTER TABLE `schedule_events` ADD `no_service` integer DEFAULT false NOT NULL;