import { eventBus } from '../../events/EventBus.js';
import { EVENT_TYPES } from '../../events/event.constants.js';
import { createLogger } from '../../utils/logger.js';
import { RiskParameters, RiskState } from '../../core/types/risk.types.js';

const logger = createLogger('DrawdownMonitor');

export type DrawdownAction = 'OK' | 'WARNING' | 'REDUCE_SIZE' | 'BLOCK_ENTRY' | 'EMERGENCY_HALT';

export class DrawdownMonitor {
  evaluate(state: RiskState, parameters: RiskParameters): DrawdownAction {
    const dd = state.drawdownPercent;

    if (dd >= parameters.drawdownEmergencyPercent) {
      logger.error(`EMERGENCY: Drawdown ${dd.toFixed(2)}% >= ${parameters.drawdownEmergencyPercent}%`);
      eventBus.publish(
        EVENT_TYPES.EMERGENCY_HALT,
        {
          reason: `Maximum drawdown exceeded: ${dd.toFixed(2)}%`,
          triggerMetric: 'drawdown',
          currentValue: dd,
          threshold: parameters.drawdownEmergencyPercent,
        },
        'DrawdownMonitor',
      );
      return 'EMERGENCY_HALT';
    }

    if (dd >= parameters.drawdownBlockEntryPercent) {
      logger.warn(`Drawdown ${dd.toFixed(2)}%: blocking new entries`);
      eventBus.publish(
        EVENT_TYPES.RISK_LIMIT_BREACHED,
        {
          limitType: 'drawdown_block_entry',
          currentValue: dd,
          threshold: parameters.drawdownBlockEntryPercent,
          action: 'BLOCK_ENTRY',
        },
        'DrawdownMonitor',
      );
      return 'BLOCK_ENTRY';
    }

    if (dd >= parameters.drawdownReduceSizePercent) {
      logger.warn(`Drawdown ${dd.toFixed(2)}%: reducing position sizes`);
      eventBus.publish(
        EVENT_TYPES.RISK_WARNING,
        {
          metric: 'drawdown_reduce_size',
          currentValue: dd,
          warningThreshold: parameters.drawdownReduceSizePercent,
        },
        'DrawdownMonitor',
      );
      return 'REDUCE_SIZE';
    }

    if (dd >= parameters.drawdownWarningPercent) {
      eventBus.publish(
        EVENT_TYPES.RISK_WARNING,
        {
          metric: 'drawdown_warning',
          currentValue: dd,
          warningThreshold: parameters.drawdownWarningPercent,
        },
        'DrawdownMonitor',
      );
      return 'WARNING';
    }

    return 'OK';
  }

  computeDrawdown(currentEquity: string, peakEquity: string): number {
    const current = parseFloat(currentEquity);
    const peak = parseFloat(peakEquity);
    if (peak <= 0) return 0;
    return Math.max(0, (peak - current) / peak * 100);
  }
}
