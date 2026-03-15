/**
 * Stripe Service
 * Handles subscription and payment operations
 */

const Stripe = require('stripe');
const config = require('../config');
const logger = require('../utils/logger');
const Organization = require('../models/Organization');

// Initialize Stripe
const stripe = process.env.STRIPE_SECRET_KEY 
  ? new Stripe(process.env.STRIPE_SECRET_KEY, {
      apiVersion: '2023-10-16',
      appInfo: {
        name: 'LabMonitor',
        version: require('../package.json').version
      }
    })
  : null;

if (!stripe && config.isProduction) {
  logger.error('Stripe not initialized - STRIPE_SECRET_KEY not set');
}

/**
 * Create a Stripe customer
 */
async function createCustomer(organizationData) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const customer = await stripe.customers.create({
      email: organizationData.billingEmail || organizationData.email,
      name: organizationData.name,
      metadata: {
        organizationId: organizationData._id.toString(),
        domain: organizationData.domain
      }
    });
    
    logger.info({ customerId: customer.id, organizationId: organizationData._id }, 'Stripe customer created');
    
    return customer;
  } catch (error) {
    logger.error({ error, organizationId: organizationData._id }, 'Failed to create Stripe customer');
    throw error;
  }
}

/**
 * Create a subscription
 */
async function createSubscription(organizationId, priceId, paymentMethodId = null) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization) {
      throw new Error('Organization not found');
    }
    
    // Create customer if doesn't exist
    let customerId = organization.subscription.stripeCustomerId;
    
    if (!customerId) {
      const customer = await createCustomer(organization);
      customerId = customer.id;
      
      organization.subscription.stripeCustomerId = customerId;
      await organization.save();
    }
    
    // Attach payment method if provided
    if (paymentMethodId) {
      await stripe.paymentMethods.attach(paymentMethodId, {
        customer: customerId
      });
      
      await stripe.customers.update(customerId, {
        invoice_settings: {
          default_payment_method: paymentMethodId
        }
      });
    }
    
    // Create subscription
    const subscription = await stripe.subscriptions.create({
      customer: customerId,
      items: [{ price: priceId }],
      payment_behavior: 'default_incomplete',
      payment_settings: {
        save_default_payment_method: 'on_subscription'
      },
      expand: ['latest_invoice.payment_intent'],
      metadata: {
        organizationId: organizationId.toString()
      }
    });
    
    // Update organization
    organization.subscription.stripeSubscriptionId = subscription.id;
    organization.subscription.stripePriceId = priceId;
    organization.subscription.status = subscription.status;
    organization.subscription.currentPeriodStart = new Date(subscription.current_period_start * 1000);
    organization.subscription.currentPeriodEnd = new Date(subscription.current_period_end * 1000);
    
    await organization.save();
    
    logger.info({ subscriptionId: subscription.id, organizationId }, 'Subscription created');
    
    return {
      subscription,
      clientSecret: subscription.latest_invoice.payment_intent?.client_secret
    };
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to create subscription');
    throw error;
  }
}

/**
 * Update subscription (upgrade/downgrade)
 */
async function updateSubscription(organizationId, newPriceId) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeSubscriptionId) {
      throw new Error('No active subscription found');
    }
    
    const subscription = await stripe.subscriptions.retrieve(
      organization.subscription.stripeSubscriptionId
    );
    
    // Update subscription with proration
    const updatedSubscription = await stripe.subscriptions.update(
      subscription.id,
      {
        items: [{
          id: subscription.items.data[0].id,
          price: newPriceId
        }],
        proration_behavior: 'create_prorations'
      }
    );
    
    // Update organization
    organization.subscription.stripePriceId = newPriceId;
    organization.subscription.status = updatedSubscription.status;
    organization.subscription.currentPeriodStart = new Date(updatedSubscription.current_period_start * 1000);
    organization.subscription.currentPeriodEnd = new Date(updatedSubscription.current_period_end * 1000);
    
    await organization.save();
    
    logger.info({ subscriptionId: subscription.id, organizationId, newPriceId }, 'Subscription updated');
    
    return updatedSubscription;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to update subscription');
    throw error;
  }
}

/**
 * Cancel subscription
 */
async function cancelSubscription(organizationId, immediately = false) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeSubscriptionId) {
      throw new Error('No active subscription found');
    }
    
    let canceledSubscription;
    
    if (immediately) {
      // Cancel immediately
      canceledSubscription = await stripe.subscriptions.cancel(
        organization.subscription.stripeSubscriptionId
      );
    } else {
      // Cancel at period end
      canceledSubscription = await stripe.subscriptions.update(
        organization.subscription.stripeSubscriptionId,
        {
          cancel_at_period_end: true
        }
      );
    }
    
    // Update organization
    organization.subscription.status = immediately ? 'canceled' : 'active';
    organization.subscription.cancelAtPeriodEnd = !immediately;
    
    await organization.save();
    
    logger.info({ 
      subscriptionId: organization.subscription.stripeSubscriptionId, 
      organizationId, 
      immediately 
    }, 'Subscription canceled');
    
    return canceledSubscription;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to cancel subscription');
    throw error;
  }
}

/**
 * Reactivate a canceled subscription
 */
async function reactivateSubscription(organizationId) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeSubscriptionId) {
      throw new Error('No subscription found');
    }
    
    const subscription = await stripe.subscriptions.update(
      organization.subscription.stripeSubscriptionId,
      {
        cancel_at_period_end: false
      }
    );
    
    // Update organization
    organization.subscription.status = 'active';
    organization.subscription.cancelAtPeriodEnd = false;
    
    await organization.save();
    
    logger.info({ subscriptionId: subscription.id, organizationId }, 'Subscription reactivated');
    
    return subscription;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to reactivate subscription');
    throw error;
  }
}

/**
 * Get upcoming invoice
 */
async function getUpcomingInvoice(organizationId) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeCustomerId) {
      throw new Error('No customer found');
    }
    
    const invoice = await stripe.invoices.retrieveUpcoming({
      customer: organization.subscription.stripeCustomerId
    });
    
    return invoice;
  } catch (error) {
    if (error.code === 'invoice_upcoming_none') {
      return null;
    }
    logger.error({ error, organizationId }, 'Failed to get upcoming invoice');
    throw error;
  }
}

/**
 * Get subscription invoices
 */
async function getInvoices(organizationId, limit = 10) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeCustomerId) {
      throw new Error('No customer found');
    }
    
    const invoices = await stripe.invoices.list({
      customer: organization.subscription.stripeCustomerId,
      limit
    });
    
    return invoices.data;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to get invoices');
    throw error;
  }
}

/**
 * Create a payment intent (for one-time payments)
 */
async function createPaymentIntent(amount, currency = 'usd', metadata = {}) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const paymentIntent = await stripe.paymentIntents.create({
      amount: Math.round(amount * 100), // Convert to cents
      currency,
      metadata
    });
    
    return paymentIntent;
  } catch (error) {
    logger.error({ error }, 'Failed to create payment intent');
    throw error;
  }
}

/**
 * Create a checkout session
 */
async function createCheckoutSession(organizationId, priceId, successUrl, cancelUrl) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization) {
      throw new Error('Organization not found');
    }
    
    const session = await stripe.checkout.sessions.create({
      customer: organization.subscription.stripeCustomerId,
      mode: 'subscription',
      line_items: [{
        price: priceId,
        quantity: 1
      }],
      success_url: successUrl,
      cancel_url: cancelUrl,
      metadata: {
        organizationId: organizationId.toString()
      }
    });
    
    return session;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to create checkout session');
    throw error;
  }
}

/**
 * Get customer portal URL
 */
async function createCustomerPortalSession(organizationId, returnUrl) {
  if (!stripe) throw new Error('Stripe not configured');
  
  try {
    const organization = await Organization.findById(organizationId);
    
    if (!organization || !organization.subscription.stripeCustomerId) {
      throw new Error('No customer found');
    }
    
    const session = await stripe.billingPortal.sessions.create({
      customer: organization.subscription.stripeCustomerId,
      return_url: returnUrl
    });
    
    return session;
  } catch (error) {
    logger.error({ error, organizationId }, 'Failed to create portal session');
    throw error;
  }
}

/**
 * Verify webhook signature
 */
function verifyWebhookSignature(payload, signature) {
  if (!stripe) throw new Error('Stripe not configured');
  
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  
  if (!webhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET not configured');
  }
  
  try {
    return stripe.webhooks.constructEvent(payload, signature, webhookSecret);
  } catch (error) {
    logger.error({ error }, 'Webhook signature verification failed');
    throw error;
  }
}

module.exports = {
  stripe,
  createCustomer,
  createSubscription,
  updateSubscription,
  cancelSubscription,
  reactivateSubscription,
  getUpcomingInvoice,
  getInvoices,
  createPaymentIntent,
  createCheckoutSession,
  createCustomerPortalSession,
  verifyWebhookSignature
};
