import { EventEmitter } from 'events';
import { logger } from '@shared/utils/logger';

/**
 * Event Bus Implementation (Phase 4)
 * Implements event-driven architecture with publish-subscribe pattern
 */

export interface Event {
  id: string;
  type: string;
  data: any;
  timestamp: Date;
  source: string;
  version: number;
  correlationId?: string;
  causationId?: string;
  metadata?: Record<string, any>;
}

interface EventHandler {
  id: string;
  eventType: string;
  handler: (event: Event) => Promise<void>;
  serviceName: string;
  retryAttempts?: number;
  retryDelay?: number;
}

interface EventSubscription {
  id: string;
  eventType: string;
  handlerId: string;
  serviceName: string;
  createdAt: Date;
  active: boolean;
}

class EventBus extends EventEmitter {
  private handlers: Map<string, EventHandler[]> = new Map();
  private subscriptions: Map<string, EventSubscription> = new Map();
  private eventHistory: Event[] = [];
  private maxHistorySize: number = 10000;
  private retryQueue: Map<string, { event: Event; attempts: number; nextRetry: Date }> = new Map();
  private retryInterval: NodeJS.Timeout | null = null;

  constructor() {
    super();
    this.startRetryProcessor();
  }

  /**
   * Publish an event to the event bus
   */
  async publish(event: Omit<Event, 'id' | 'timestamp' | 'version'>): Promise<string> {
    const fullEvent: Event = {
      ...event,
      id: this.generateEventId(),
      timestamp: new Date(),
      version: 1
    };

    // Add to history
    this.addToHistory(fullEvent);

    // Log event
    logger.info('Event published', {
      eventId: fullEvent.id,
      eventType: fullEvent.type,
      source: fullEvent.source,
      timestamp: fullEvent.timestamp
    });

    // Emit event
    this.emit(fullEvent.type, fullEvent);

    // Process handlers
    await this.processEventHandlers(fullEvent);

    return fullEvent.id;
  }

  /**
   * Subscribe to an event type
   */
  subscribe(eventType: string, handler: (event: Event) => Promise<void>, serviceName: string, options?: {
    retryAttempts?: number;
    retryDelay?: number;
  }): string {
    const handlerId = this.generateHandlerId();
    
    const eventHandler: EventHandler = {
      id: handlerId,
      eventType,
      handler,
      serviceName,
      retryAttempts: options?.retryAttempts || 3,
      retryDelay: options?.retryDelay || 1000
    };

    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, []);
    }
    this.handlers.get(eventType)!.push(eventHandler);

    // Create subscription record
    const subscription: EventSubscription = {
      id: handlerId,
      eventType,
      handlerId,
      serviceName,
      createdAt: new Date(),
      active: true
    };
    this.subscriptions.set(handlerId, subscription);

    logger.info('Event subscription created', {
      subscriptionId: handlerId,
      eventType,
      serviceName
    });

    return handlerId;
  }

  /**
   * Unsubscribe from an event type
   */
  unsubscribe(subscriptionId: string): boolean {
    const subscription = this.subscriptions.get(subscriptionId);
    
    if (!subscription) {
      return false;
    }

    // Remove from handlers
    const handlers = this.handlers.get(subscription.eventType);
    if (handlers) {
      const index = handlers.findIndex(h => h.id === subscription.handlerId);
      if (index > -1) {
        handlers.splice(index, 1);
      }
    }

    // Mark subscription as inactive
    subscription.active = false;
    this.subscriptions.delete(subscriptionId);

    logger.info('Event subscription removed', {
      subscriptionId,
      eventType: subscription.eventType
    });

    return true;
  }

  /**
   * Process event handlers for a published event
   */
  private async processEventHandlers(event: Event): Promise<void> {
    const handlers = this.handlers.get(event.type) || [];
    
    const promises = handlers.map(async (eventHandler) => {
      try {
        await eventHandler.handler(event);
      } catch (error) {
        logger.error('Event handler failed', {
          eventId: event.id,
          eventType: event.type,
          serviceName: eventHandler.serviceName,
          error: error.message
        });

        // Add to retry queue
        this.addToRetryQueue(event, eventHandler);
      }
    });

    await Promise.allSettled(promises);
  }

  /**
   * Add failed event to retry queue
   */
  private addToRetryQueue(event: Event, handler: EventHandler): void {
    const retryKey = `${event.id}:${handler.id}`;
    
    this.retryQueue.set(retryKey, {
      event,
      attempts: 0,
      nextRetry: new Date(Date.now() + handler.retryDelay!)
    });
  }

  /**
   * Start retry processor
   */
  private startRetryProcessor(): void {
    this.retryInterval = setInterval(async () => {
      await this.processRetryQueue();
    }, 5000); // Process every 5 seconds
  }

  /**
   * Process retry queue
   */
  private async processRetryQueue(): Promise<void> {
    const now = new Date();
    const retryKeys: string[] = [];

    for (const [retryKey, retryItem] of this.retryQueue) {
      if (now >= retryItem.nextRetry) {
        retryKeys.push(retryKey);
      }
    }

    for (const retryKey of retryKeys) {
      const retryItem = this.retryQueue.get(retryKey);
      if (!retryItem) continue;

      const { event, attempts } = retryItem;
      const handlerId = retryKey.split(':')[1];

      // Find handler
      let handler: EventHandler | undefined;
      for (const handlers of this.handlers.values()) {
        const found = handlers.find(h => h.id === handlerId);
        if (found) {
          handler = found;
          break;
        }
      }

      if (!handler) {
        this.retryQueue.delete(retryKey);
        continue;
      }

      try {
        await handler.handler(event);
        this.retryQueue.delete(retryKey);
        
        logger.info('Event handler succeeded on retry', {
          eventId: event.id,
          eventType: event.type,
          serviceName: handler.serviceName,
          attempts: attempts + 1
        });
      } catch (error) {
        retryItem.attempts++;
        
        if (retryItem.attempts >= handler.retryAttempts!) {
          this.retryQueue.delete(retryKey);
          
          logger.error('Event handler failed after max retries', {
            eventId: event.id,
            eventType: event.type,
            serviceName: handler.serviceName,
            attempts: retryItem.attempts,
            error: error.message
          });
        } else {
          retryItem.nextRetry = new Date(Date.now() + handler.retryDelay! * Math.pow(2, retryItem.attempts));
          
          logger.warn('Event handler retry scheduled', {
            eventId: event.id,
            eventType: event.type,
            serviceName: handler.serviceName,
            attempts: retryItem.attempts,
            nextRetry: retryItem.nextRetry
          });
        }
      }
    }
  }

  /**
   * Add event to history
   */
  private addToHistory(event: Event): void {
    this.eventHistory.push(event);
    
    // Trim history if too large
    if (this.eventHistory.length > this.maxHistorySize) {
      this.eventHistory = this.eventHistory.slice(-this.maxHistorySize);
    }
  }

  /**
   * Get event history
   */
  getEventHistory(eventType?: string, limit?: number): Event[] {
    let history = this.eventHistory;
    
    if (eventType) {
      history = history.filter(event => event.type === eventType);
    }
    
    if (limit) {
      history = history.slice(-limit);
    }
    
    return history;
  }

  /**
   * Get subscription statistics
   */
  getSubscriptionStatistics(): {
    totalSubscriptions: number;
    activeSubscriptions: number;
    eventTypeCounts: Record<string, number>;
    serviceCounts: Record<string, number>;
  } {
    const activeSubscriptions = Array.from(this.subscriptions.values()).filter(s => s.active);
    
    const eventTypeCounts = activeSubscriptions.reduce((acc, sub) => {
      acc[sub.eventType] = (acc[sub.eventType] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    const serviceCounts = activeSubscriptions.reduce((acc, sub) => {
      acc[sub.serviceName] = (acc[sub.serviceName] || 0) + 1;
      return acc;
    }, {} as Record<string, number>);

    return {
      totalSubscriptions: this.subscriptions.size,
      activeSubscriptions: activeSubscriptions.length,
      eventTypeCounts,
      serviceCounts
    };
  }

  /**
   * Get retry queue statistics
   */
  getRetryQueueStatistics(): {
    retryQueueSize: number;
    retryAttemptsByService: Record<string, number>;
  } {
    const retryAttemptsByService: Record<string, number> = {};

    for (const [retryKey, retryItem] of this.retryQueue) {
      const handlerId = retryKey.split(':')[1];
      
      // Find service name
      for (const handlers of this.handlers.values()) {
        const handler = handlers.find(h => h.id === handlerId);
        if (handler) {
          retryAttemptsByService[handler.serviceName] = (retryAttemptsByService[handler.serviceName] || 0) + 1;
          break;
        }
      }
    }

    return {
      retryQueueSize: this.retryQueue.size,
      retryAttemptsByService
    };
  }

  /**
   * Generate unique event ID
   */
  private generateEventId(): string {
    return `event_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Generate unique handler ID
   */
  private generateHandlerId(): string {
    return `handler_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Stop event bus
   */
  stop(): void {
    if (this.retryInterval) {
      clearInterval(this.retryInterval);
      this.retryInterval = null;
    }
    
    this.removeAllListeners();
    this.handlers.clear();
    this.subscriptions.clear();
    this.eventHistory = [];
    this.retryQueue.clear();
    
    logger.info('Event bus stopped');
  }
}

// Create singleton instance
export const eventBus = new EventBus();

export default EventBus;
