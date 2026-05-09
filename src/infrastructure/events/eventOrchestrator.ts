import { eventBus, Event } from '../events/eventBus';
import { messageQueue, Message } from '../queue/messageQueue';
import { logger } from '@shared/utils/logger';

/**
 * Event-Driven Architecture Orchestrator (Phase 4)
 * Coordinates events, message queues, and service communication
 */

interface ServiceEvent {
  serviceName: string;
  eventType: string;
  data: any;
  timestamp: Date;
  userId?: string;
  sessionId?: string;
}

interface EventFlow {
  id: string;
  name: string;
  trigger: string;
  steps: EventStep[];
  active: boolean;
}

interface EventStep {
  id: string;
  type: 'publish' | 'queue' | 'transform' | 'filter';
  config: any;
  nextStepId?: string;
}

class EventDrivenOrchestrator {
  private eventFlows: Map<string, EventFlow> = new Map();
  private serviceSubscriptions: Map<string, string[]> = new Map(); // serviceName -> subscriptionIds
  private eventMetrics: Map<string, { count: number; lastProcessed: Date }> = new Map();

  constructor() {
    this.setupDefaultEventFlows();
    this.setupEventMetrics();
  }

  /**
   * Setup default event flows
   */
  private setupDefaultEventFlows(): void {
    const defaultFlows: EventFlow[] = [
      {
        id: 'user-registration-flow',
        name: 'User Registration Flow',
        trigger: 'UserRegistered',
        active: true,
        steps: [
          {
            id: 'send-welcome-email',
            type: 'queue',
            config: {
              queueName: 'email-notifications',
              priority: 'high',
              template: 'welcome-email'
            }
          },
          {
            id: 'update-analytics',
            type: 'publish',
            config: {
              eventType: 'UserAnalyticsUpdated',
              transform: (data: any) => ({ userId: data.id, action: 'registered' })
            }
          },
          {
            id: 'create-user-profile',
            type: 'queue',
            config: {
              queueName: 'user-events',
              priority: 'normal'
            }
          }
        ]
      },
      {
        id: 'payment-completed-flow',
        name: 'Payment Completed Flow',
        trigger: 'PaymentCompleted',
        active: true,
        steps: [
          {
            id: 'send-receipt',
            type: 'queue',
            config: {
              queueName: 'email-notifications',
              priority: 'high',
              template: 'payment-receipt'
            }
          },
          {
            id: 'update-subscription',
            type: 'queue',
            config: {
              queueName: 'user-events',
              priority: 'high'
            }
          },
          {
            id: 'notify-analytics',
            type: 'publish',
            config: {
              eventType: 'RevenueAnalyticsUpdated'
            }
          }
        ]
      },
      {
        id: 'course-enrollment-flow',
        name: 'Course Enrollment Flow',
        trigger: 'CourseEnrolled',
        active: true,
        steps: [
          {
            id: 'send-confirmation',
            type: 'queue',
            config: {
              queueName: 'email-notifications',
              priority: 'normal',
              template: 'enrollment-confirmation'
            }
          },
          {
            id: 'update-progress',
            type: 'queue',
            config: {
              queueName: 'analytics-events',
              priority: 'normal'
            }
          },
          {
            id: 'notify-instructor',
            type: 'queue',
            config: {
              queueName: 'messaging-events',
              priority: 'low'
            }
          }
        ]
      }
    ];

    defaultFlows.forEach(flow => {
      this.eventFlows.set(flow.id, flow);
    });

    logger.info('Event flows initialized', {
      flowCount: defaultFlows.length,
      flowNames: defaultFlows.map(f => f.name)
    });
  }

  /**
   * Setup event metrics tracking
   */
  private setupEventMetrics(): void {
    // Subscribe to all events for metrics
    eventBus.subscribe('*', async (event: Event) => {
      this.updateEventMetrics(event.type);
    }, 'orchestrator-metrics');
  }

  /**
   * Update event metrics
   */
  private updateEventMetrics(eventType: string): void {
    const current = this.eventMetrics.get(eventType) || { count: 0, lastProcessed: new Date() };
    
    this.eventMetrics.set(eventType, {
      count: current.count + 1,
      lastProcessed: new Date()
    });
  }

  /**
   * Register service for event-driven communication
   */
  registerService(serviceName: string, eventTypes: string[]): void {
    const subscriptionIds: string[] = [];

    eventTypes.forEach(eventType => {
      const subscriptionId = eventBus.subscribe(eventType, async (event: Event) => {
        await this.handleServiceEvent(serviceName, event);
      }, serviceName);

      subscriptionIds.push(subscriptionId);
    });

    this.serviceSubscriptions.set(serviceName, subscriptionIds);

    logger.info('Service registered for events', {
      serviceName,
      eventTypes: eventTypes.length,
      subscriptionIds: subscriptionIds.length
    });
  }

  /**
   * Handle service event
   */
  private async handleServiceEvent(serviceName: string, event: Event): Promise<void> {
    try {
      // Update metrics
      this.updateEventMetrics(event.type);

      // Process event flows
      await this.processEventFlows(event);

      logger.debug('Service event handled', {
        serviceName,
        eventType: event.type,
        eventId: event.id
      });
    } catch (error) {
      logger.error('Service event handling failed', {
        serviceName,
        eventType: event.type,
        error: error.message
      });
    }
  }

  /**
   * Process event flows for a given event
   */
  private async processEventFlows(event: Event): Promise<void> {
    const activeFlows = Array.from(this.eventFlows.values())
      .filter(flow => flow.active && flow.trigger === event.type);

    const flowPromises = activeFlows.map(flow => 
      this.processEventFlow(flow, event)
    );

    await Promise.allSettled(flowPromises);
  }

  /**
   * Process a single event flow
   */
  private async processEventFlow(flow: EventFlow, event: Event): Promise<void> {
    try {
      for (const step of flow.steps) {
        await this.processEventStep(step, event);
      }

      logger.debug('Event flow processed', {
        flowId: flow.id,
        flowName: flow.name,
        eventId: event.id
      });
    } catch (error) {
      logger.error('Event flow processing failed', {
        flowId: flow.id,
        flowName: flow.name,
        eventId: event.id,
        error: error.message
      });
    }
  }

  /**
   * Process a single event step
   */
  private async processEventStep(step: EventStep, event: Event): Promise<void> {
    switch (step.type) {
      case 'publish':
        await this.processPublishStep(step, event);
        break;
      case 'queue':
        await this.processQueueStep(step, event);
        break;
      case 'transform':
        await this.processTransformStep(step, event);
        break;
      case 'filter':
        await this.processFilterStep(step, event);
        break;
      default:
        logger.warn('Unknown event step type', { stepType: step.type });
    }
  }

  /**
   * Process publish step
   */
  private async processPublishStep(step: EventStep, event: Event): Promise<void> {
    const config = step.config;
    let eventData = event.data;

    // Apply transformation if specified
    if (config.transform && typeof config.transform === 'function') {
      eventData = config.transform(eventData);
    }

    await eventBus.publish({
      type: config.eventType,
      data: eventData,
      source: event.source,
      correlationId: event.id,
      causationId: event.id
    });
  }

  /**
   * Process queue step
   */
  private async processQueueStep(step: EventStep, event: Event): Promise<void> {
    const config = step.config;
    
    await messageQueue.enqueue(config.queueName, {
      type: event.type,
      payload: {
        ...event.data,
        config: config.template || null
      },
      priority: config.priority || 'normal',
      maxAttempts: 3,
      delay: 0
    });
  }

  /**
   * Process transform step
   */
  private async processTransformStep(step: EventStep, event: Event): Promise<void> {
    const config = step.config;
    
    if (config.transform && typeof config.transform === 'function') {
      const transformedData = config.transform(event.data);
      
      // Update event data for subsequent steps
      event.data = transformedData;
    }
  }

  /**
   * Process filter step
   */
  private async processFilterStep(step: EventStep, event: Event): Promise<void> {
    const config = step.config;
    
    if (config.filter && typeof config.filter === 'function') {
      const shouldContinue = config.filter(event.data);
      
      if (!shouldContinue) {
        throw new Error('Event filtered out');
      }
    }
  }

  /**
   * Publish service event
   */
  async publishServiceEvent(serviceEvent: ServiceEvent): Promise<string> {
    const eventId = await eventBus.publish({
      type: serviceEvent.eventType,
      data: serviceEvent.data,
      source: serviceEvent.serviceName,
      correlationId: serviceEvent.sessionId,
      metadata: {
        userId: serviceEvent.userId,
        serviceName: serviceEvent.serviceName,
        timestamp: serviceEvent.timestamp
      }
    });

    logger.info('Service event published', {
      eventId,
      serviceName: serviceEvent.serviceName,
      eventType: serviceEvent.eventType
    });

    return eventId;
  }

  /**
   * Get event metrics
   */
  getEventMetrics(): {
    totalEvents: number;
    eventTypeMetrics: Record<string, { count: number; lastProcessed: Date }>;
    activeFlows: number;
    registeredServices: number;
  } {
    const totalEvents = Array.from(this.eventMetrics.values())
      .reduce((sum, metric) => sum + metric.count, 0);

    const eventTypeMetrics = Object.fromEntries(this.eventMetrics);

    return {
      totalEvents,
      eventTypeMetrics,
      activeFlows: Array.from(this.eventFlows.values()).filter(flow => flow.active).length,
      registeredServices: this.serviceSubscriptions.size
    };
  }

  /**
   * Get flow statistics
   */
  getFlowStatistics(): {
    totalFlows: number;
    activeFlows: number;
    flowDetails: Array<{
      id: string;
      name: string;
      trigger: string;
      steps: number;
      active: boolean;
    }>;
  } {
    const flows = Array.from(this.eventFlows.values());
    
    return {
      totalFlows: flows.length,
      activeFlows: flows.filter(flow => flow.active).length,
      flowDetails: flows.map(flow => ({
        id: flow.id,
        name: flow.name,
        trigger: flow.trigger,
        steps: flow.steps.length,
        active: flow.active
      }))
    };
  }

  /**
   * Add new event flow
   */
  addEventFlow(flow: EventFlow): void {
    this.eventFlows.set(flow.id, flow);
    
    logger.info('Event flow added', {
      flowId: flow.id,
      flowName: flow.name,
      trigger: flow.trigger
    });
  }

  /**
   * Activate/deactivate event flow
   */
  setFlowActive(flowId: string, active: boolean): void {
    const flow = this.eventFlows.get(flowId);
    
    if (flow) {
      flow.active = active;
      
      logger.info('Event flow status updated', {
        flowId,
        flowName: flow.name,
        active
      });
    }
  }

  /**
   * Unregister service
   */
  unregisterService(serviceName: string): void {
    const subscriptionIds = this.serviceSubscriptions.get(serviceName) || [];
    
    subscriptionIds.forEach(subscriptionId => {
      eventBus.unsubscribe(subscriptionId);
    });
    
    this.serviceSubscriptions.delete(serviceName);
    
    logger.info('Service unregistered', {
      serviceName,
      subscriptionCount: subscriptionIds.length
    });
  }

  /**
   * Stop orchestrator
   */
  stop(): void {
    // Unregister all services
    for (const serviceName of this.serviceSubscriptions.keys()) {
      this.unregisterService(serviceName);
    }
    
    // Clear data
    this.eventFlows.clear();
    this.eventMetrics.clear();
    
    logger.info('Event-driven orchestrator stopped');
  }
}

// Create singleton instance
export const eventOrchestrator = new EventDrivenOrchestrator();

export default EventDrivenOrchestrator;
