/** CPU, memory and wall time of the current CLI process, for run reports. */
export interface ResourceReport {
  readonly wallSeconds: number;
  readonly userCpuSeconds: number;
  readonly systemCpuSeconds: number;
  readonly maxRssMegabytes: number;
  readonly heapUsedMegabytes: number;
}

export function resourceReport(startedNs: bigint): ResourceReport {
  const usage = process.resourceUsage();
  const round = (n: number) => Math.round(n * 1000) / 1000;
  return {
    wallSeconds: round(Number(process.hrtime.bigint() - startedNs) / 1e9),
    userCpuSeconds: round(usage.userCPUTime / 1e6),
    systemCpuSeconds: round(usage.systemCPUTime / 1e6),
    // maxRSS is reported in kilobytes by Node.
    maxRssMegabytes: round(usage.maxRSS / 1024),
    heapUsedMegabytes: round(process.memoryUsage().heapUsed / 1048576),
  };
}
