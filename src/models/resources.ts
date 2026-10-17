export interface SessionDeliveryStats {
  inFlightEvents: number;
  inFlightBytes: number;
  maxInFlightBytes: number;
  parserBytes: number;
  maxParserBytes: number;
  cacheBudgetBytes: number;
  waits: number;
  memory: {
    totalBytes: number;
    availableBytes: number;
    reserveBytes: number;
    dataBudgetBytes: number;
  };
}
