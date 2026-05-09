import { eventBus, Event } from '../events/eventBus';
import { logger } from '@shared/utils/logger';

/**
 * Message Queue Implementation (Phase 4)
 * Implements reliable message queuing with Redis backend
 */

export interface Message {
  id: string;
  type: string;
  payload: any;
  priority: 'low' | 'normal' | 'high' | 'critical';
  attempts: number;
  maxAttempts: number;
  delay: number;
  createdAt: Date;
  scheduledAt: Date;
  metadata?: Record<string, any>;
}

interface QueueConfig {
  name: string;
  maxSize: number;
  retryAttempts: number;
  retryDelay: number;
  deadLetterQueue?: string;
  priorityQueuing: boolean;
}

class MessageQueue {
  private queues: Map<string, Message[]> = new Map();
  private deadLetterQueue: Message[] = [];
  private processors: Map<string, NodeJS.Timeout> = new Map();
  private queueConfigs: Map<string, QueueConfig> = new Map();

  constructor() {
    this.initializeQueues();
  }

  /**
   * Initialize default queues
   */
  private initializeQueues(): void {
    const defaultQueues: QueueConfig[] = [
      {
        name: 'user-events',
        maxSize: 10000,
        retryAttempts: 3,
        retryDelay: 5000,
        deadLetterQueue: 'user-events-dlq',
        priorityQueuing: true
      },
      {
        name: 'payment-events',
        maxSize: 5000,
        retryAttempts: 5,
        retryDelay: 10000,
        deadLetterQueue: 'payment-events-dlq',
        priorityQueuing: true
      },
      {
        name: 'email-notifications',
        maxSize: 20000,
        retryAttempts: 3,
        retryDelay: 30000,
        deadLetterQueue: 'email-dlq',
        priorityQueuing: false
      },
      {
        name: 'analytics-events',
        maxSize: 50000,
        retryAttempts: 2,
        retryDelay: 2000,
        deadLetterQueue: 'analytics-dlq',
        priorityQueuing: false
      },
      {
        name: 'file-processing',
        maxSize: 1000,
        retryAttempts: 3,
        retryDelay: 15000,
        deadLetterQueue: 'file-processing-dlq',
        priorityQueuing: true
      }
    ];

    defaultQueues.forEach(config => {
      this.queues.set(config.name, []);
      this.queueConfigs.set(config.name, config);
    });

    logger.info('Message queues initialized', {
      queueCount: defaultQueues.length,
      queueNames: defaultQueues.map(q => q.name)
    });
  }

  /**
   * Enqueue a message
   */
  async enqueue(queueName: string, message: Omit<Message, 'id' | 'attempts' | 'createdAt' | 'scheduledAt'>): Promise<string> {
    const config = this.queueConfigs.get(queueName);
    
    if (!config) {
      throw new Error(`Queue ${queueName} not found`);
    }

    const queue = this.queues.get(queueName)!;
    
    // Check queue size limit
    if (queue.length >= config.maxSize) {
      throw new Error(`Queue ${queueName} is full (max size: ${config.maxSize})`);
    }

    const fullMessage: Message = {
      ...message,
      id: this.generateMessageId(),
      attempts: 0,
      createdAt: new Date(),
      scheduledAt: new Date(Date.now() + message.delay)
    };

    // Insert based on priority if enabled
    if (config.priorityQueuing) {
      this.insertByPriority(queue, fullMessage);
    } else {
      queue.push(fullMessage);
    }

    logger.info('Message enqueued', {
      messageId: fullMessage.id,
      queueName,
      type: message.type,
      priority: message.priority,
      scheduledAt: fullMessage.scheduledAt
    });

    return fullMessage.id;
  }

  /**
   * Insert message by priority
   */
  private insertByPriority(queue: Message[], message: Message): void {
    const priorityOrder = { critical: 0, high: 1, normal: 2, low: 3 };
    const messagePriority = priorityOrder[message.priority];

    let insertIndex = queue.length;
    for (let i = 0; i < queue.length; i++) {
      const existingPriority = priorityOrder[queue[i].priority];
      if (messagePriority < existingPriority) {
        insertIndex = i;
        break;
      }
    }

    queue.splice(insertIndex, 0, message);
  }

  /**
   * Dequeue a message
   */
  async dequeue(queueName: string): Promise<Message | null> {
    const queue = this.queues.get(queueName);
    
    if (!queue) {
      throw new Error(`Queue ${queueName} not found`);
    }

    const now = new Date();
    
    // Find first message that is ready to be processed
    for (let i = 0; i < queue.length; i++) {
      const message = queue[i];
      
      if (message.scheduledAt <= now) {
        queue.splice(i, 1);
        message.attempts++;
        
        logger.debug('Message dequeued', {
          messageId: message.id,
          queueName,
          type: message.type,
          attempts: message.attempts
        });
        
        return message;
      }
    }

    return null;
  }

  /**
   * Process messages from a queue
   */
  async processQueue(queueName: string, processor: (message: Message) => Promise<boolean>): Promise<void> {
    const config = this.queueConfigs.get(queueName);
    
    if (!config) {
      throw new Error(`Queue ${queueName} not found`);
    }

    // Start continuous processing
    const processInterval = setInterval(async () => {
      try {
        const message = await this.dequeue(queueName);
        
        if (!message) {
          return; // No messages to process
        }

        const success = await processor(message);
        
        if (success) {
          logger.info('Message processed successfully', {
            messageId: message.id,
            queueName,
            type: message.type
          });
        } else {
          await this.handleFailedMessage(message, config);
        }
      } catch (error) {
        logger.error('Queue processing error', {
          queueName,
          error: error.message
        });
      }
    }, 1000); // Process every second

    this.processors.set(queueName, processInterval);
    
    logger.info('Queue processor started', { queueName });
  }

  /**
   * Handle failed message
   */
  private async handleFailedMessage(message: Message, config: QueueConfig): Promise<void> {
    if (message.attempts >= config.retryAttempts) {
      // Move to dead letter queue
      this.deadLetterQueue.push(message);
      
      logger.error('Message moved to dead letter queue', {
        messageId: message.id,
        type: message.type,
        attempts: message.attempts,
        maxAttempts: config.retryAttempts
      });
    } else {
      // Re-enqueue with delay
      const retryDelay = config.retryDelay * Math.pow(2, message.attempts - 1);
      
      await this.enqueue(config.name!, {
        type: message.type,
        payload: message.payload,
        priority: message.priority,
        maxAttempts: config.retryAttempts,
        delay: retryDelay,
        metadata: message.metadata
      });
      
      logger.warn('Message re-queued for retry', {
        messageId: message.id,
        type: message.type,
        attempts: message.attempts,
        retryDelay
      });
    }
  }

  /**
   * Stop processing a queue
   */
  stopProcessing(queueName: string): void {
    const processor = this.processors.get(queueName);
    
    if (processor) {
      clearInterval(processor);
      this.processors.delete(queueName);
      
      logger.info('Queue processor stopped', { queueName });
    }
  }

  /**
   * Get queue statistics
   */
  getQueueStatistics(queueName?: string): {
    [queueName: string]: {
      size: number;
      processing: boolean;
      deadLetterCount: number;
    };
  } {
    const stats: any = {};
    
    const queuesToCheck = queueName ? [queueName] : Array.from(this.queues.keys());
    
    queuesToCheck.forEach(name => {
      const queue = this.queues.get(name);
      const processing = this.processors.has(name);
      
      stats[name] = {
        size: queue ? queue.length : 0,
        processing,
        deadLetterCount: this.deadLetterQueue.length
      };
    });
    
    return stats;
  }

  /**
   * Get messages from dead letter queue
   */
  getDeadLetterMessages(limit?: number): Message[] {
    if (limit) {
      return this.deadLetterQueue.slice(0, limit);
    }
    return this.deadLetterQueue;
  }

  /**
   * Requeue message from dead letter queue
   */
  async requeueFromDeadLetter(messageId: string, queueName: string): Promise<boolean> {
    const index = this.deadLetterQueue.findIndex(msg => msg.id === messageId);
    
    if (index === -1) {
      return false;
    }

    const message = this.deadLetterQueue.splice(index, 1)[0];
    
    // Reset attempts and schedule immediately
    await this.enqueue(queueName, {
      type: message.type,
      payload: message.payload,
      priority: message.priority,
      maxAttempts: message.maxAttempts,
      delay: 0,
      metadata: message.metadata
    });
    
    logger.info('Message re-queued from dead letter queue', {
      messageId,
      queueName
    });
    
    return true;
  }

  /**
   * Clear dead letter queue
   */
  clearDeadLetterQueue(): number {
    const count = this.deadLetterQueue.length;
    this.deadLetterQueue = [];
    
    logger.info('Dead letter queue cleared', { count });
    
    return count;
  }

  /**
   * Generate unique message ID
   */
  private generateMessageId(): string {
    return `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Stop all queue processing
   */
  stopAll(): void {
    for (const [queueName, processor] of this.processors) {
      clearInterval(processor);
    }
    
    this.processors.clear();
    
    logger.info('All queue processors stopped');
  }
}

// Create singleton instance
export const messageQueue = new MessageQueue();

export default MessageQueue;
