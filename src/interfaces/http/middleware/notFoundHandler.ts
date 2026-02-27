import { Request, Response, NextFunction } from 'express';
import { NotFoundError } from '@interfaces/http/middleware/errorHandler';

export const notFoundHandler = (req: Request, res: Response, next: NextFunction): void => {
  const error = new NotFoundError(`Route ${req.originalUrl} not found`);
  next(error);
};
