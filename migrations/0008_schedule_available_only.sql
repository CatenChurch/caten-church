-- 不能服事加「只可以」：only = 1 代表只有 when 那些時候可以服事。
ALTER TABLE `schedule_unavailable` ADD `only` integer DEFAULT false NOT NULL;