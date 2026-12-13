-- 指定格子併進服事表：每一格只存一份（schedule_cells），指定格子是 locked = 1 的格子。
-- 原本同一格可能同時在 schedule_fixed 和 schedule_cells（例如先排過，後來才指定），以指定格子為準。
ALTER TABLE `schedule_cells` ADD `locked` integer DEFAULT false NOT NULL;--> statement-breakpoint
INSERT INTO `schedule_cells` (`year`, `date`, `role`, `names`, `locked`, `updated_by`)
SELECT `year`, `date`, `role`, `names`, 1, 'migration' FROM `schedule_fixed` WHERE true
ON CONFLICT (`year`, `date`, `role`) DO UPDATE SET `names` = excluded.`names`, `locked` = 1;--> statement-breakpoint
DROP TABLE `schedule_fixed`;
