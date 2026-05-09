import { logger } from '@shared/utils/logger';

/**
 * Web Application Firewall (WAF) Implementation (Phase 5)
 * Implements security rules and threat protection
 */

interface WAFRule {
  id: string;
  name: string;
  type: 'ip_whitelist' | 'ip_blacklist' | 'rate_limit' | 'sql_injection' | 'xss' | 'request_validation';
  enabled: boolean;
  priority: number;
  conditions: WAFCondition[];
  action: 'allow' | 'block' | 'challenge';
  parameters?: Record<string, any>;
}

interface WAFCondition {
  field: 'ip' | 'user_agent' | 'url' | 'method' | 'headers' | 'body' | 'query';
  operator: 'equals' | 'contains' | 'regex' | 'in' | 'not_in' | 'starts_with' | 'ends_with';
  value: string | string[] | RegExp | RegExp[];
  caseSensitive?: boolean;
}

interface WAFEvent {
  id: string;
  timestamp: Date;
  clientIP: string;
  method: string;
  url: string;
  userAgent: string;
  ruleId?: string;
  ruleName?: string;
  action: 'allowed' | 'blocked' | 'challenged';
  reason: string;
  riskScore: number;
  metadata?: Record<string, any>;
}

interface WAFMetrics {
  totalRequests: number;
  allowedRequests: number;
  blockedRequests: number;
  challengedRequests: number;
  topAttackers: Array<{ ip: string; count: number; blocked: boolean }>;
  topAttackedEndpoints: Array<{ url: string; count: number }>;
  ruleTriggerCounts: Record<string, number>;
  averageRiskScore: number;
}

class WebApplicationFirewall {
  private rules: Map<string, WAFRule> = new Map();
  private events: WAFEvent[] = [];
  private metrics: WAFMetrics = {
    totalRequests: 0,
    allowedRequests: 0,
    blockedRequests: 0,
    challengedRequests: 0,
    topAttackers: [],
    topAttackedEndpoints: [],
    ruleTriggerCounts: {},
    averageRiskScore: 0
  };
  private maxEvents: number = 10000;
  private readonly MALICIOUS_PATTERNS = {
    sqlInjection: [
      /(\b(union|select|insert|update|delete|drop|create|alter|exec|execute)\b)/i,
      /(;)|(\-\-)|(\b(or|and)\b.*=)/i,
      /(\b(waitfor|delay)\b)/i
    ],
    xss: [
      /(<script[^>]*>.*?<\/script>)/gi,
      /(javascript:|on\w+\s*=)/gi,
      /(<iframe[^>]*>)/gi,
      /(<object[^>]*>)/gi,
      /(<embed[^>]*>)/gi
    ],
    pathTraversal: [
      /(\.\.\/|\.\.\\)/g,
      /(%2e%2e%2f|%2e%2e%5c)/gi
    ],
    commandInjection: [
      /(;\s*(rm|ls|cat|whoami|pwd|id)\s)/i,
      /(\|\s*(nc|netcat|wget|curl)\s)/i,
      /(&&\s*(rm|ls|cat)\s)/i
    ]
  };

  constructor() {
    this.initializeDefaultRules();
  }

  /**
   * Initialize default WAF rules
   */
  private initializeDefaultRules(): void {
    const defaultRules: WAFRule[] = [
      {
        id: 'ip-whitelist',
        name: 'IP Whitelist',
        type: 'ip_whitelist',
        enabled: true,
        priority: 1,
        conditions: [
          {
            field: 'ip',
            operator: 'in',
            value: ['127.0.0.1', '::1'], // localhost
            caseSensitive: false
          }
        ],
        action: 'allow'
      },
      {
        id: 'ip-blacklist',
        name: 'IP Blacklist',
        type: 'ip_blacklist',
        enabled: true,
        priority: 2,
        conditions: [
          {
            field: 'ip',
            operator: 'in',
            value: [], // Will be populated dynamically
            caseSensitive: false
          }
        ],
        action: 'block'
      },
      {
        id: 'sql-injection-protection',
        name: 'SQL Injection Protection',
        type: 'sql_injection',
        enabled: true,
        priority: 10,
        conditions: [
          {
            field: 'query',
            operator: 'regex',
            value: this.MALICIOUS_PATTERNS.sqlInjection,
            caseSensitive: false
          },
          {
            field: 'body',
            operator: 'regex',
            value: this.MALICIOUS_PATTERNS.sqlInjection,
            caseSensitive: false
          }
        ],
        action: 'block'
      },
      {
        id: 'xss-protection',
        name: 'XSS Protection',
        type: 'xss',
        enabled: true,
        priority: 11,
        conditions: [
          {
            field: 'query',
            operator: 'regex',
            value: this.MALICIOUS_PATTERNS.xss,
            caseSensitive: false
          },
          {
            field: 'body',
            operator: 'regex',
            value: this.MALICIOUS_PATTERNS.xss,
            caseSensitive: false
          }
        ],
        action: 'block'
      },
      {
        id: 'path-traversal-protection',
        name: 'Path Traversal Protection',
        type: 'request_validation',
        enabled: true,
        priority: 12,
        conditions: [
          {
            field: 'url',
            operator: 'regex',
            value: this.MALICIOUS_PATTERNS.pathTraversal,
            caseSensitive: false
          }
        ],
        action: 'block'
      },
      {
        id: 'request-size-limit',
        name: 'Request Size Limit',
        type: 'request_validation',
        enabled: true,
        priority: 20,
        conditions: [
          {
            field: 'headers',
            operator: 'regex',
            value: /content-length:\s*(\d+)/i,
            caseSensitive: false
          }
        ],
        action: 'block',
        parameters: { maxSize: 10485760 } // 10MB
      },
      {
        id: 'suspicious-user-agents',
        name: 'Suspicious User Agents',
        type: 'request_validation',
        enabled: true,
        priority: 15,
        conditions: [
          {
            field: 'user_agent',
            operator: 'contains',
            value: ['sqlmap', 'nikto', 'nmap', 'masscan', 'zap', 'burp'],
            caseSensitive: false
          }
        ],
        action: 'challenge'
      }
    ];

    defaultRules.forEach(rule => {
      this.rules.set(rule.id, rule);
    });

    logger.info('WAF initialized with default rules', {
      ruleCount: defaultRules.length,
      rules: defaultRules.map(r => r.name)
    });
  }

  /**
   * Evaluate request against WAF rules
   */
  async evaluateRequest(request: {
    ip: string;
    method: string;
    url: string;
    headers: Record<string, string>;
    body?: string;
    query?: Record<string, string>;
    userAgent?: string;
  }): Promise<{
    allowed: boolean;
    action: 'allow' | 'block' | 'challenge';
    ruleId?: string;
    ruleName?: string;
    reason: string;
    riskScore: number;
  }> {
    const startTime = Date.now();
    
    try {
      // Update metrics
      this.metrics.totalRequests++;
      
      // Get enabled rules sorted by priority
      const enabledRules = Array.from(this.rules.values())
        .filter(rule => rule.enabled)
        .sort((a, b) => a.priority - b.priority);

      let riskScore = 0;
      let matchedRule: WAFRule | null = null;
      let reason = 'Request allowed';

      // Evaluate each rule
      for (const rule of enabledRules) {
        const ruleResult = await this.evaluateRule(rule, request);
        
        if (ruleResult.matched) {
          matchedRule = rule;
          riskScore += ruleResult.riskScore;
          reason = ruleResult.reason;
          
          // Update rule trigger count
          this.metrics.ruleTriggerCounts[rule.id] = 
            (this.metrics.ruleTriggerCounts[rule.id] || 0) + 1;
          
          // If rule action is block or challenge, stop evaluation
          if (rule.action === 'block' || rule.action === 'challenge') {
            break;
          }
        }
      }

      // Determine final action
      let action: 'allow' | 'block' | 'challenge';
      if (matchedRule) {
        action = matchedRule.action;
      } else {
        action = 'allow';
        reason = 'No rules matched';
      }

      // Update metrics based on action
      if (action === 'allow') {
        this.metrics.allowedRequests++;
      } else if (action === 'block') {
        this.metrics.blockedRequests++;
      } else if (action === 'challenge') {
        this.metrics.challengedRequests++;
      }

      // Create WAF event
      const event: WAFEvent = {
        id: this.generateEventId(),
        timestamp: new Date(),
        clientIP: request.ip,
        method: request.method,
        url: request.url,
        userAgent: request.userAgent || '',
        ruleId: matchedRule?.id,
        ruleName: matchedRule?.name,
        action: action === 'allow' ? 'allowed' : action === 'block' ? 'blocked' : 'challenged',
        reason,
        riskScore
      };

      this.addEvent(event);
      this.updateMetrics(event);

      logger.debug('WAF evaluation completed', {
        action,
        ruleId: matchedRule?.id,
        riskScore,
        duration: Date.now() - startTime
      });

      return {
        allowed: action === 'allow',
        action,
        ruleId: matchedRule?.id,
        ruleName: matchedRule?.name,
        reason,
        riskScore
      };
    } catch (error) {
      logger.error('WAF evaluation error', {
        error: error.message,
        request: {
          ip: request.ip,
          method: request.method,
          url: request.url
        }
      });
      
      // Fail open - allow request if WAF fails
      return {
        allowed: true,
        action: 'allow',
        reason: 'WAF evaluation failed - allowing request',
        riskScore: 0
      };
    }
  }

  /**
   * Evaluate a single rule
   */
  private async evaluateRule(rule: WAFRule, request: any): Promise<{
    matched: boolean;
    riskScore: number;
    reason: string;
  }> {
    let matched = false;
    let riskScore = 0;
    let reason = '';

    for (const condition of rule.conditions) {
      const fieldValue = this.getFieldValue(request, condition.field);
      const conditionResult = this.evaluateCondition(condition, fieldValue);
      
      if (conditionResult.matched) {
        matched = true;
        riskScore += conditionResult.riskScore;
        
        if (!reason) {
          reason = conditionResult.reason;
        }
      }
    }

    return {
      matched,
      riskScore,
      reason: reason || `Rule ${rule.name} matched`
    };
  }

  /**
   * Get field value from request
   */
  private getFieldValue(request: any, field: string): any {
    switch (field) {
      case 'ip':
        return request.ip;
      case 'method':
        return request.method;
      case 'url':
        return request.url;
      case 'user_agent':
        return request.userAgent || '';
      case 'headers':
        return request.headers || {};
      case 'body':
        return request.body || '';
      case 'query':
        return request.query || {};
      default:
        return '';
    }
  }

  /**
   * Evaluate condition
   */
  private evaluateCondition(condition: WAFCondition, value: any): {
    matched: boolean;
    riskScore: number;
    reason: string;
  } {
    let matched = false;
    let riskScore = 0;
    let reason = '';

    switch (condition.operator) {
      case 'equals':
        matched = value === condition.value;
        riskScore = matched ? 10 : 0;
        reason = matched ? `Field ${condition.field} equals ${condition.value}` : '';
        break;

      case 'contains':
        const containsValue = Array.isArray(condition.value) ? condition.value : [condition.value];
        matched = containsValue.some(pattern => 
          value.toString().toLowerCase().includes(pattern.toString().toLowerCase())
        );
        riskScore = matched ? 15 : 0;
        reason = matched ? `Field ${condition.field} contains suspicious content` : '';
        break;

      case 'regex':
        if (condition.value instanceof RegExp) {
          matched = condition.value.test(value.toString());
        } else if (Array.isArray(condition.value)) {
          matched = (condition.value as any[]).some(pattern => 
            pattern instanceof RegExp ? pattern.test(value.toString()) : false
          );
        }
        riskScore = matched ? 25 : 0;
        reason = matched ? `Field ${condition.field} matches malicious pattern` : '';
        break;

      case 'in':
        const inList = Array.isArray(condition.value) ? condition.value : [];
        matched = inList.includes(value.toString());
        riskScore = matched ? 5 : 0;
        reason = matched ? `Field ${condition.field} in restricted list` : '';
        break;

      case 'not_in':
        const notInList = Array.isArray(condition.value) ? condition.value : [];
        matched = !notInList.includes(value.toString());
        riskScore = matched ? 3 : 0;
        reason = matched ? `Field ${condition.field} not in allowed list` : '';
        break;

      case 'starts_with':
        matched = value.toString().startsWith(condition.value.toString());
        riskScore = matched ? 8 : 0;
        reason = matched ? `Field ${condition.field} starts with ${condition.value}` : '';
        break;

      case 'ends_with':
        matched = value.toString().endsWith(condition.value.toString());
        riskScore = matched ? 8 : 0;
        reason = matched ? `Field ${condition.field} ends with ${condition.value}` : '';
        break;
    }

    return { matched, riskScore, reason };
  }

  /**
   * Add IP to blacklist
   */
  addIPToBlacklist(ip: string, reason?: string): void {
    const blacklistRule = this.rules.get('ip-blacklist');
    
    if (blacklistRule) {
      const condition = blacklistRule.conditions.find(c => c.field === 'ip' && c.operator === 'in');
      
      if (condition && Array.isArray(condition.value)) {
        (condition.value as string[]).push(ip);
        
        logger.info('IP added to blacklist', {
          ip,
          reason: reason || 'Manual addition'
        });
      }
    }
  }

  /**
   * Remove IP from blacklist
   */
  removeIPFromBlacklist(ip: string): void {
    const blacklistRule = this.rules.get('ip-blacklist');
    
    if (blacklistRule) {
      const condition = blacklistRule.conditions.find(c => c.field === 'ip' && c.operator === 'in');
      
      if (condition && Array.isArray(condition.value)) {
        const index = (condition.value as string[]).indexOf(ip);
        if (index > -1) {
          (condition.value as string[]).splice(index, 1);
          
          logger.info('IP removed from blacklist', { ip });
        }
      }
    }
  }

  /**
   * Add custom rule
   */
  addRule(rule: WAFRule): void {
    this.rules.set(rule.id, rule);
    
    logger.info('WAF rule added', {
      ruleId: rule.id,
      ruleName: rule.name,
      ruleType: rule.type
    });
  }

  /**
   * Remove rule
   */
  removeRule(ruleId: string): void {
    const rule = this.rules.get(ruleId);
    
    if (rule) {
      this.rules.delete(ruleId);
      
      logger.info('WAF rule removed', {
        ruleId,
        ruleName: rule.name
      });
    }
  }

  /**
   * Enable/disable rule
   */
  setRuleEnabled(ruleId: string, enabled: boolean): void {
    const rule = this.rules.get(ruleId);
    
    if (rule) {
      rule.enabled = enabled;
      
      logger.info('WAF rule status updated', {
        ruleId,
        ruleName: rule.name,
        enabled
      });
    }
  }

  /**
   * Add event to history
   */
  private addEvent(event: WAFEvent): void {
    this.events.push(event);
    
    // Trim events if too many
    if (this.events.length > this.maxEvents) {
      this.events = this.events.slice(-this.maxEvents);
    }
  }

  /**
   * Update metrics
   */
  private updateMetrics(event: WAFEvent): void {
    // Update top attackers
    const attackerIndex = this.metrics.topAttackers.findIndex(a => a.ip === event.clientIP);
    
    if (attackerIndex > -1) {
      this.metrics.topAttackers[attackerIndex].count++;
    } else {
      this.metrics.topAttackers.push({
        ip: event.clientIP,
        count: 1,
        blocked: event.action === 'blocked'
      });
    }

    // Sort and keep top 10
    this.metrics.topAttackers.sort((a, b) => b.count - a.count);
    this.metrics.topAttackers = this.metrics.topAttackers.slice(0, 10);

    // Update top attacked endpoints
    const endpointIndex = this.metrics.topAttackedEndpoints.findIndex(e => e.url === event.url);
    
    if (endpointIndex > -1) {
      this.metrics.topAttackedEndpoints[endpointIndex].count++;
    } else {
      this.metrics.topAttackedEndpoints.push({
        url: event.url,
        count: 1
      });
    }

    // Sort and keep top 10
    this.metrics.topAttackedEndpoints.sort((a, b) => b.count - a.count);
    this.metrics.topAttackedEndpoints = this.metrics.topAttackedEndpoints.slice(0, 10);

    // Update average risk score
    const totalEvents = this.metrics.totalRequests;
    const currentAvg = this.metrics.averageRiskScore;
    this.metrics.averageRiskScore = (currentAvg * (totalEvents - 1) + event.riskScore) / totalEvents;
  }

  /**
   * Get WAF statistics
   */
  getStatistics(): {
    metrics: WAFMetrics;
    ruleCount: number;
    enabledRules: number;
    recentEvents: WAFEvent[];
    ruleDetails: Array<{
      id: string;
      name: string;
      type: string;
      enabled: boolean;
      priority: number;
      triggerCount: number;
    }>;
  } {
    const ruleDetails = Array.from(this.rules.values()).map(rule => ({
      id: rule.id,
      name: rule.name,
      type: rule.type,
      enabled: rule.enabled,
      priority: rule.priority,
      triggerCount: this.metrics.ruleTriggerCounts[rule.id] || 0
    }));

    return {
      metrics: { ...this.metrics },
      ruleCount: this.rules.size,
      enabledRules: Array.from(this.rules.values()).filter(rule => rule.enabled).length,
      recentEvents: this.events.slice(-100), // Last 100 events
      ruleDetails
    };
  }

  /**
   * Get events by IP
   */
  getEventsByIP(ip: string, limit: number = 50): WAFEvent[] {
    return this.events
      .filter(event => event.clientIP === ip)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  /**
   * Get events by rule
   */
  getEventsByRule(ruleId: string, limit: number = 50): WAFEvent[] {
    return this.events
      .filter(event => event.ruleId === ruleId)
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  /**
   * Generate event ID
   */
  private generateEventId(): string {
    return `waf_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  /**
   * Clear events
   */
  clearEvents(): void {
    this.events = [];
    
    logger.info('WAF events cleared');
  }

  /**
   * Reset metrics
   */
  resetMetrics(): void {
    this.metrics = {
      totalRequests: 0,
      allowedRequests: 0,
      blockedRequests: 0,
      challengedRequests: 0,
      topAttackers: [],
      topAttackedEndpoints: [],
      ruleTriggerCounts: {},
      averageRiskScore: 0
    };
    
    logger.info('WAF metrics reset');
  }

  /**
   * Stop WAF
   */
  stop(): void {
    this.events = [];
    this.rules.clear();
    
    logger.info('WAF stopped');
  }
}

// Create singleton instance
export const webApplicationFirewall = new WebApplicationFirewall();

export default WebApplicationFirewall;
