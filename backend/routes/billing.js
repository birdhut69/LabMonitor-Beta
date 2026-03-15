/**
 * Billing Routes
 * Subscription and payment management endpoints
 */

const express = require('express');
const router = express.Router();
const { protect, restrictTo } = require('../middleware/auth');
const stripeService = require('../services/stripeService');
const emailService = require('../services/emailService');
const Organization = require('../models/Organization');
const logger = require('../utils/logger');
const { auditUserAction } = require('../middleware/auditLog');

/**
 * @route   POST /api/billing/subscription
 * @desc    Create a new subscription
 * @access  Private (Admin)
 */
router.post('/subscription', 
  protect, 
  restrictTo('admin', 'superadmin'),
  auditUserAction('subscription.created'),
  async (req, res, next) => {
    try {
      const { priceId, paymentMethodId } = req.body;
      const organizationId = req.user.organizationId;
      
      if (!priceId) {
        return res.status(400).json({
          success: false,
          message: 'Price ID is required'
        });
      }
      
      const result = await stripeService.createSubscription(
        organizationId,
        priceId,
        paymentMethodId
      );
      
      res.status(201).json({
        success: true,
        message: 'Subscription created successfully',
        subscription: result.subscription,
        clientSecret: result.clientSecret
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   PUT /api/billing/subscription
 * @desc    Update subscription (upgrade/downgrade)
 * @access  Private (Admin)
 */
router.put('/subscription',
  protect,
  restrictTo('admin', 'superadmin'),
  auditUserAction('subscription.updated'),
  async (req, res, next) => {
    try {
      const { priceId } = req.body;
      const organizationId = req.user.organizationId;
      
      if (!priceId) {
        return res.status(400).json({
          success: false,
          message: 'New price ID is required'
        });
      }
      
      const subscription = await stripeService.updateSubscription(
        organizationId,
        priceId
      );
      
      res.json({
        success: true,
        message: 'Subscription updated successfully',
        subscription
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   DELETE /api/billing/subscription
 * @desc    Cancel subscription
 * @access  Private (Admin)
 */
router.delete('/subscription',
  protect,
  restrictTo('admin', 'superadmin'),
  auditUserAction('subscription.canceled'),
  async (req, res, next) => {
    try {
      const { immediately = false } = req.body;
      const organizationId = req.user.organizationId;
      
      const subscription = await stripeService.cancelSubscription(
        organizationId,
        immediately
      );
      
      res.json({
        success: true,
        message: immediately 
          ? 'Subscription canceled immediately' 
          : 'Subscription will be canceled at period end',
        subscription
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   POST /api/billing/subscription/reactivate
 * @desc    Reactivate a canceled subscription
 * @access  Private (Admin)
 */
router.post('/subscription/reactivate',
  protect,
  restrictTo('admin', 'superadmin'),
  auditUserAction('subscription.reactivated'),
  async (req, res, next) => {
    try {
      const organizationId = req.user.organizationId;
      
      const subscription = await stripeService.reactivateSubscription(organizationId);
      
      res.json({
        success: true,
        message: 'Subscription reactivated successfully',
        subscription
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   GET /api/billing/invoices
 * @desc    Get subscription invoices
 * @access  Private (Admin)
 */
router.get('/invoices',
  protect,
  restrictTo('admin', 'superadmin'),
  async (req, res, next) => {
    try {
      const { limit = 10 } = req.query;
      const organizationId = req.user.organizationId;
      
      const invoices = await stripeService.getInvoices(organizationId, parseInt(limit));
      
      res.json({
        success: true,
        invoices
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   GET /api/billing/invoice/upcoming
 * @desc    Get upcoming invoice
 * @access  Private (Admin)
 */
router.get('/invoice/upcoming',
  protect,
  restrictTo('admin', 'superadmin'),
  async (req, res, next) => {
    try {
      const organizationId = req.user.organizationId;
      
      const invoice = await stripeService.getUpcomingInvoice(organizationId);
      
      res.json({
        success: true,
        invoice
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   POST /api/billing/checkout
 * @desc    Create Stripe checkout session
 * @access  Private (Admin)
 */
router.post('/checkout',
  protect,
  restrictTo('admin', 'superadmin'),
  async (req, res, next) => {
    try {
      const { priceId, successUrl, cancelUrl } = req.body;
      const organizationId = req.user.organizationId;
      
      if (!priceId || !successUrl || !cancelUrl) {
        return res.status(400).json({
          success: false,
          message: 'Price ID, success URL, and cancel URL are required'
        });
      }
      
      const session = await stripeService.createCheckoutSession(
        organizationId,
        priceId,
        successUrl,
        cancelUrl
      );
      
      res.json({
        success: true,
        sessionId: session.id,
        url: session.url
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   POST /api/billing/portal
 * @desc    Create customer portal session
 * @access  Private (Admin)
 */
router.post('/portal',
  protect,
  restrictTo('admin', 'superadmin'),
  async (req, res, next) => {
    try {
      const { returnUrl } = req.body;
      const organizationId = req.user.organizationId;
      
      if (!returnUrl) {
        return res.status(400).json({
          success: false,
          message: 'Return URL is required'
        });
      }
      
      const session = await stripeService.createCustomerPortalSession(
        organizationId,
        returnUrl
      );
      
      res.json({
        success: true,
        url: session.url
      });
    } catch (error) {
      next(error);
    }
  }
);

/**
 * @route   POST /api/billing/webhook
 * @desc    Handle Stripe webhooks
 * @access  Public (Stripe signature verification)
 */
router.post('/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const signature = req.headers['stripe-signature'];
    
    try {
      // Verify webhook signature
      const event = stripeService.verifyWebhookSignature(req.body, signature);
      
      logger.info({ type: event.type, id: event.id }, 'Stripe webhook received');
      
      // Handle different event types
      switch (event.type) {
        case 'customer.subscription.created':
          await handleSubscriptionCreated(event.data.object);
          break;
          
        case 'customer.subscription.updated':
          await handleSubscriptionUpdated(event.data.object);
          break;
          
        case 'customer.subscription.deleted':
          await handleSubscriptionDeleted(event.data.object);
          break;
          
        case 'invoice.payment_succeeded':
          await handlePaymentSucceeded(event.data.object);
          break;
          
        case 'invoice.payment_failed':
          await handlePaymentFailed(event.data.object);
          break;
          
        case 'customer.subscription.trial_will_end':
          await handleTrialWillEnd(event.data.object);
          break;
          
        default:
          logger.info({ type: event.type }, 'Unhandled webhook event type');
      }
      
      res.json({ received: true });
    } catch (error) {
      logger.error({ error }, 'Webhook processing failed');
      res.status(400).send('Webhook processing error');
    }
  }
);

/**
 * Handle subscription created webhook
 */
async function handleSubscriptionCreated(subscription) {
  const organizationId = subscription.metadata.organizationId;
  
  if (!organizationId) {
    logger.warn({ subscriptionId: subscription.id }, 'Subscription created without organizationId');
    return;
  }
  
  const organization = await Organization.findById(organizationId);
  
  if (!organization) {
    logger.error({ organizationId }, 'Organization not found for subscription');
    return;
  }
  
  organization.subscription.stripeSubscriptionId = subscription.id;
  organization.subscription.status = subscription.status;
  organization.subscription.currentPeriodStart = new Date(subscription.current_period_start * 1000);
  organization.subscription.currentPeriodEnd = new Date(subscription.current_period_end * 1000);
  
  await organization.save();
  
  logger.info({ organizationId, subscriptionId: subscription.id }, 'Subscription created webhook processed');
}

/**
 * Handle subscription updated webhook
 */
async function handleSubscriptionUpdated(subscription) {
  const organizationId = subscription.metadata.organizationId;
  
  if (!organizationId) {
    // Try to find organization by subscription ID
    const organization = await Organization.findOne({
      'subscription.stripeSubscriptionId': subscription.id
    });
    
    if (!organization) {
      logger.warn({ subscriptionId: subscription.id }, 'Organization not found for subscription update');
      return;
    }
    
    await updateOrganizationSubscription(organization, subscription);
  } else {
    const organization = await Organization.findById(organizationId);
    
    if (!organization) {
      logger.error({ organizationId }, 'Organization not found');
      return;
    }
    
    await updateOrganizationSubscription(organization, subscription);
  }
}

/**
 * Handle subscription deleted webhook
 */
async function handleSubscriptionDeleted(subscription) {
  const organization = await Organization.findOne({
    'subscription.stripeSubscriptionId': subscription.id
  });
  
  if (!organization) {
    logger.warn({ subscriptionId: subscription.id }, 'Organization not found for subscription deletion');
    return;
  }
  
  organization.subscription.status = 'canceled';
  organization.subscription.canceledAt = new Date();
  
  await organization.save();
  
  logger.info({ organizationId: organization._id, subscriptionId: subscription.id }, 'Subscription deleted webhook processed');
}

/**
 * Handle payment succeeded webhook
 */
async function handlePaymentSucceeded(invoice) {
  const organization = await Organization.findOne({
    'subscription.stripeCustomerId': invoice.customer
  });
  
  if (!organization) {
    logger.warn({ customerId: invoice.customer }, 'Organization not found for payment');
    return;
  }
  
  // Update payment status
  organization.subscription.lastPaymentAt = new Date();
  organization.subscription.lastPaymentAmount = invoice.amount_paid / 100;
  
  await organization.save();
  
  logger.info({ 
    organizationId: organization._id, 
    amount: invoice.amount_paid / 100 
  }, 'Payment succeeded webhook processed');
  
  // Send payment receipt email to organization admins
  try {
    const User = require('../models/User');
    const admins = await User.find({ 
      organizationId: organization._id, 
      role: { $in: ['admin', 'superadmin'] },
      active: true 
    }).select('email');
    
    for (const admin of admins) {
      await emailService.sendPaymentReceipt(
        admin.email,
        organization.name,
        invoice.amount_paid,
        invoice.hosted_invoice_url
      );
    }
  } catch (emailError) {
    logger.error({ error: emailError }, 'Failed to send payment receipt email');
  }
}

/**
 * Handle payment failed webhook
 */
async function handlePaymentFailed(invoice) {
  const organization = await Organization.findOne({
    'subscription.stripeCustomerId': invoice.customer
  });
  
  if (!organization) {
    logger.warn({ customerId: invoice.customer }, 'Organization not found for failed payment');
    return;
  }
  
  logger.warn({ 
    organizationId: organization._id, 
    amount: invoice.amount_due / 100 
  }, 'Payment failed webhook processed');
  
  // Send payment failure notification email to organization admins
  try {
    const User = require('../models/User');
    const admins = await User.find({ 
      organizationId: organization._id, 
      role: { $in: ['admin', 'superadmin'] },
      active: true 
    }).select('email');
    
    // Calculate retry date (typically 3 days later)
    const retryDate = invoice.next_payment_attempt 
      ? new Date(invoice.next_payment_attempt * 1000) 
      : null;
    
    for (const admin of admins) {
      await emailService.sendPaymentFailed(
        admin.email,
        organization.name,
        invoice.amount_due,
        retryDate
      );
    }
  } catch (emailError) {
    logger.error({ error: emailError }, 'Failed to send payment failure email');
  }
  
  // Implement retry logic - mark organization for payment review
  organization.subscription.paymentFailed = true;
  organization.subscription.lastPaymentFailedAt = new Date();
  await organization.save();
}

/**
 * Handle trial will end webhook
 */
async function handleTrialWillEnd(subscription) {
  const organization = await Organization.findOne({
    'subscription.stripeSubscriptionId': subscription.id
  });
  
  if (!organization) {
    logger.warn({ subscriptionId: subscription.id }, 'Organization not found for trial ending');
    return;
  }
  
  logger.info({ organizationId: organization._id }, 'Trial will end webhook processed');
  
  // Send trial ending notification email to organization admins
  try {
    const User = require('../models/User');
    const admins = await User.find({ 
      organizationId: organization._id, 
      role: { $in: ['admin', 'superadmin'] },
      active: true 
    }).select('email');
    
    const trialEndDate = new Date(subscription.trial_end * 1000);
    
    for (const admin of admins) {
      await emailService.sendTrialEnding(
        admin.email,
        organization.name,
        trialEndDate
      );
    }
  } catch (emailError) {
    logger.error({ error: emailError }, 'Failed to send trial ending email');
  }
}

/**
 * Update organization subscription from Stripe subscription object
 */
async function updateOrganizationSubscription(organization, subscription) {
  organization.subscription.status = subscription.status;
  organization.subscription.currentPeriodStart = new Date(subscription.current_period_start * 1000);
  organization.subscription.currentPeriodEnd = new Date(subscription.current_period_end * 1000);
  organization.subscription.cancelAtPeriodEnd = subscription.cancel_at_period_end;
  
  if (subscription.canceled_at) {
    organization.subscription.canceledAt = new Date(subscription.canceled_at * 1000);
  }
  
  await organization.save();
  
  logger.info({ organizationId: organization._id, subscriptionId: subscription.id }, 'Subscription updated webhook processed');
}

module.exports = router;
