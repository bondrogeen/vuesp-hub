export class LogicalValidationError extends TypeError {
  constructor(message: string) {
    super(message);
    this.name = 'LogicalValidationError';
  }
}

export class LogicalNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LogicalNotFoundError';
  }
}
