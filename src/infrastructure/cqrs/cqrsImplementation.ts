import { PrismaClient } from '@prisma/client';
import { databaseCluster } from '../database/databaseCluster';
import { logger } from '@shared/utils/logger';

/**
 * CQRS Implementation (Command Query Responsibility Segregation)
 * Separates read and write operations for better performance and scalability
 */

interface CommandHandler<TCommand, TResult> {
  handle(command: TCommand): Promise<TResult>;
}

interface QueryHandler<TQuery, TResult> {
  handle(query: TQuery): Promise<TResult>;
}

interface Event {
  id: string;
  type: string;
  data: any;
  timestamp: Date;
  aggregateId: string;
  version: number;
}

class EventBus {
  private handlers: Map<string, Function[]> = new Map();

  subscribe(eventType: string, handler: Function): void {
    if (!this.handlers.has(eventType)) {
      this.handlers.set(eventType, []);
    }
    this.handlers.get(eventType)!.push(handler);
  }

  async publish(event: Event): Promise<void> {
    const handlers = this.handlers.get(event.type) || [];
    
    await Promise.all(
      handlers.map(async handler => {
        try {
          await handler(event);
        } catch (error) {
          logger.error('Event handler failed', {
            eventType: event.type,
            error: error.message
          });
        }
      })
    );
  }
}

// Command definitions
interface CreateUserCommand {
  type: 'CreateUser';
  data: {
    email: string;
    firstName: string;
    lastName: string;
    role: string;
  };
}

interface UpdateUserCommand {
  type: 'UpdateUser';
  data: {
    id: string;
    updates: Partial<{
      firstName: string;
      lastName: string;
      email: string;
      role: string;
    }>;
  };
}

interface DeleteUserCommand {
  type: 'DeleteUser';
  data: {
    id: string;
  };
}

// Query definitions
interface GetUserByIdQuery {
  type: 'GetUserById';
  data: {
    id: string;
  };
}

interface GetUsersQuery {
  type: 'GetUsers';
  data: {
    page?: number;
    limit?: number;
    filters?: {
      role?: string;
      status?: string;
    };
  };
}

interface GetUserStatsQuery {
  type: 'GetUserStats';
  data: {};
}

// Command Handlers
class CreateUserCommandHandler implements CommandHandler<CreateUserCommand, any> {
  constructor(private eventBus: EventBus) {}

  async handle(command: CreateUserCommand): Promise<any> {
    const { data } = command;
    
    // Execute write operation on primary database
    const result = await databaseCluster.executeWriteQuery(async (prisma) => {
      const user = await prisma.user.create({
        data: {
          email: data.email,
          firstName: data.firstName,
          lastName: data.lastName,
          role: data.role as any,
          status: 'ACTIVE',
          createdAt: new Date(),
          updatedAt: new Date()
        }
      });

      // Publish event
      await this.eventBus.publish({
        id: `event_${Date.now()}_${Math.random()}`,
        type: 'UserCreated',
        data: user,
        timestamp: new Date(),
        aggregateId: user.id,
        version: 1
      });

      return user;
    });

    logger.info('User created', { userId: result.id, email: result.email });
    return result;
  }
}

class UpdateUserCommandHandler implements CommandHandler<UpdateUserCommand, any> {
  constructor(private eventBus: EventBus) {}

  async handle(command: UpdateUserCommand): Promise<any> {
    const { data } = command;
    
    const result = await databaseCluster.executeWriteQuery(async (prisma) => {
      const user = await prisma.user.update({
        where: { id: data.id },
        data: {
          ...data.updates,
          updatedAt: new Date(),
          role: data.updates.role as any
        }
      });

      // Publish event
      await this.eventBus.publish({
        id: `event_${Date.now()}_${Math.random()}`,
        type: 'UserUpdated',
        data: { id: user.id, updates: data.updates },
        timestamp: new Date(),
        aggregateId: user.id,
        version: 1
      });

      return user;
    });

    logger.info('User updated', { userId: result.id });
    return result;
  }
}

class DeleteUserCommandHandler implements CommandHandler<DeleteUserCommand, any> {
  constructor(private eventBus: EventBus) {}

  async handle(command: DeleteUserCommand): Promise<void> {
    const { data } = command;
    
    await databaseCluster.executeWriteQuery(async (prisma) => {
      await prisma.user.delete({
        where: { id: data.id }
      });

      // Publish event
      await this.eventBus.publish({
        id: `event_${Date.now()}_${Math.random()}`,
        type: 'UserDeleted',
        data: { id: data.id },
        timestamp: new Date(),
        aggregateId: data.id,
        version: 1
      });
    });

    logger.info('User deleted', { userId: data.id });
  }
}

// Query Handlers
class GetUserByIdQueryHandler implements QueryHandler<GetUserByIdQuery, any> {
  async handle(query: GetUserByIdQuery): Promise<any> {
    const { data } = query;
    
    // Execute read operation on replica
    const result = await databaseCluster.executeReadQuery(async (prisma) => {
      return await prisma.user.findUnique({
        where: { id: data.id },
        select: {
          id: true,
          email: true,
          firstName: true,
          lastName: true,
          role: true,
          status: true,
          createdAt: true,
          updatedAt: true
        }
      });
    });

    return result;
  }
}

class GetUsersQueryHandler implements QueryHandler<GetUsersQuery, any> {
  async handle(query: GetUsersQuery): Promise<any> {
    const { data } = query;
    const page = data.page || 1;
    const limit = data.limit || 10;
    const skip = (page - 1) * limit;
    
    // Execute read operation on replica
    const result = await databaseCluster.executeReadQuery(async (prisma) => {
      const where: any = {};
      
      if (data.filters?.role) {
        where.role = data.filters.role;
      }
      
      if (data.filters?.status) {
        where.status = data.filters.status;
      }

      const [users, total] = await Promise.all([
        prisma.user.findMany({
          where,
          select: {
            id: true,
            email: true,
            firstName: true,
            lastName: true,
            role: true,
            status: true,
            createdAt: true,
            updatedAt: true
          },
          skip,
          take: limit,
          orderBy: { createdAt: 'desc' }
        }),
        prisma.user.count({ where })
      ]);

      return {
        users,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit)
        }
      };
    });

    return result;
  }
}

class GetUserStatsQueryHandler implements QueryHandler<GetUserStatsQuery, any> {
  async handle(query: GetUserStatsQuery): Promise<any> {
    // Execute read operation on replica
    const result = await databaseCluster.executeReadQuery(async (prisma) => {
      const [totalUsers, activeUsers, usersByRole, recentUsers] = await Promise.all([
        prisma.user.count(),
        prisma.user.count({ where: { status: 'ACTIVE' } }),
        prisma.user.groupBy({
          by: ['role'],
          _count: { role: true }
        }),
        prisma.user.count({
          where: {
            createdAt: {
              gte: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) // Last 30 days
            }
          }
        })
      ]);

      return {
        totalUsers,
        activeUsers,
        usersByRole: usersByRole.reduce((acc, item) => {
          acc[item.role] = item._count.role;
          return acc;
        }, {} as Record<string, number>),
        recentUsers
      };
    });

    return result;
  }
}

// Projection Handlers (for read models)
class UserProjectionHandler {
  constructor(private eventBus: EventBus) {
    this.setupEventHandlers();
  }

  private setupEventHandlers(): void {
    this.eventBus.subscribe('UserCreated', this.handleUserCreated.bind(this));
    this.eventBus.subscribe('UserUpdated', this.handleUserUpdated.bind(this));
    this.eventBus.subscribe('UserDeleted', this.handleUserDeleted.bind(this));
  }

  private async handleUserCreated(event: Event): Promise<void> {
    // Update read model (could be in different database like Elasticsearch)
    logger.info('Updating user projection for created user', {
      userId: event.data.id
    });
    
    // In a real implementation, you'd update Elasticsearch or another read-optimized store
  }

  private async handleUserUpdated(event: Event): Promise<void> {
    // Update read model
    logger.info('Updating user projection for updated user', {
      userId: event.data.id
    });
  }

  private async handleUserDeleted(event: Event): Promise<void> {
    // Update read model
    logger.info('Updating user projection for deleted user', {
      userId: event.data.id
    });
  }
}

// CQRS Bus
class CQRSBus {
  private commandHandlers: Map<string, CommandHandler<any, any>> = new Map();
  private queryHandlers: Map<string, QueryHandler<any, any>> = new Map();
  private eventBus: EventBus;

  constructor() {
    this.eventBus = new EventBus();
    this.setupHandlers();
  }

  private setupHandlers(): void {
    // Command handlers
    this.commandHandlers.set('CreateUser', new CreateUserCommandHandler(this.eventBus));
    this.commandHandlers.set('UpdateUser', new UpdateUserCommandHandler(this.eventBus));
    this.commandHandlers.set('DeleteUser', new DeleteUserCommandHandler(this.eventBus));

    // Query handlers
    this.queryHandlers.set('GetUserById', new GetUserByIdQueryHandler());
    this.queryHandlers.set('GetUsers', new GetUsersQueryHandler());
    this.queryHandlers.set('GetUserStats', new GetUserStatsQueryHandler());

    // Projection handlers
    new UserProjectionHandler(this.eventBus);
  }

  async executeCommand<TCommand, TResult>(command: TCommand): Promise<TResult> {
    const handler = this.commandHandlers.get((command as any).type);
    
    if (!handler) {
      throw new Error(`No command handler found for ${(command as any).type}`);
    }

    logger.info('Executing command', {
      commandType: (command as any).type,
      commandData: (command as any).data
    });

    const result = await handler.handle(command as any);
    return result;
  }

  async executeQuery<TQuery, TResult>(query: TQuery): Promise<TResult> {
    const handler = this.queryHandlers.get((query as any).type);
    
    if (!handler) {
      throw new Error(`No query handler found for ${(query as any).type}`);
    }

    logger.debug('Executing query', {
      queryType: (query as any).type,
      queryData: (query as any).data
    });

    const result = await handler.handle(query as any);
    return result;
  }

  getEventBus(): EventBus {
    return this.eventBus;
  }
}

// Create singleton instance
export const cqrsBus = new CQRSBus();

// Export command and query types
export {
  CreateUserCommand,
  UpdateUserCommand,
  DeleteUserCommand,
  GetUserByIdQuery,
  GetUsersQuery,
  GetUserStatsQuery
};

export default CQRSBus;
