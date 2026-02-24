// OpenNews - Cron 调度器

export class Scheduler {
  private timers: Map<string, Timer> = new Map();

  /**
   * 注册定时任务
   * @param name 任务名称
   * @param cronExpr cron 表达式 (简化版: "分 时 日 月 周")
   * @param fn 执行函数
   */
  schedule(name: string, cronExpr: string, fn: () => Promise<void>) {
    const intervalMs = this.cronToInterval(cronExpr);

    // 计算到下一次执行的延迟
    const nextRun = this.getNextRunTime(cronExpr);
    const delay = nextRun.getTime() - Date.now();

    console.log(
      `[Scheduler] "${name}" scheduled, next run: ${nextRun.toLocaleString()}`
    );

    // 先延迟到首次执行时间，然后周期执行
    const initialTimer = setTimeout(async () => {
      await this.execute(name, fn);

      const interval = setInterval(async () => {
        await this.execute(name, fn);
      }, intervalMs);

      this.timers.set(name, interval);
    }, Math.max(delay, 0));

    this.timers.set(`${name}-initial`, initialTimer);
  }

  /**
   * 立即执行指定任务
   */
  async runNow(name: string, fn: () => Promise<void>) {
    await this.execute(name, fn);
  }

  private async execute(name: string, fn: () => Promise<void>) {
    console.log(`[Scheduler] Running "${name}" at ${new Date().toLocaleString()}`);
    try {
      await fn();
      console.log(`[Scheduler] "${name}" completed`);
    } catch (err) {
      console.error(`[Scheduler] "${name}" failed:`, err);
    }
  }

  stop(name?: string) {
    if (name) {
      const timer = this.timers.get(name);
      if (timer) {
        clearInterval(timer);
        this.timers.delete(name);
      }
      const initial = this.timers.get(`${name}-initial`);
      if (initial) {
        clearTimeout(initial);
        this.timers.delete(`${name}-initial`);
      }
    } else {
      for (const [key, timer] of this.timers) {
        if (key.endsWith("-initial")) {
          clearTimeout(timer);
        } else {
          clearInterval(timer);
        }
      }
      this.timers.clear();
    }
  }

  private cronToInterval(cronExpr: string): number {
    // 简化实现：支持 "分 时 * * *" 格式的每日任务
    // 完整 cron 解析可后续引入专用库
    const parts = cronExpr.split(" ");
    if (parts.length < 5) return 24 * 60 * 60 * 1000; // 默认每天

    // 判断是否每天执行
    const [, , day, , ] = parts;
    if (day === "*") {
      return 24 * 60 * 60 * 1000; // 每天
    }

    return 24 * 60 * 60 * 1000;
  }

  private getNextRunTime(cronExpr: string): Date {
    const parts = cronExpr.split(" ");
    const minute = parseInt(parts[0] || "0", 10);
    const hour = parseInt(parts[1] || "8", 10);

    const now = new Date();
    const next = new Date();
    next.setHours(hour, minute, 0, 0);

    if (next <= now) {
      next.setDate(next.getDate() + 1);
    }

    return next;
  }
}
