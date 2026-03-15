/**
 * Stripe Service Tests
 */

const stripeService = require('../../services/stripeService');
const Organization = require('../../models/Organization');
const testDb = require('../helpers/testDatabase');

// Mock Stripe
jest.mock('stripe', () => {
  return jest.fn().mockImplementation(() => ({
    customers: {
      create: jest.fn(),
      update: jest.fn()
    },
    subscriptions: {
      create: jest.fn(),
      retrieve: jest.fn(),
      update: jest.fn(),
      cancel: jest.fn()
    },
    invoices: {
      list: jest.fn(),
      retrieveUpcoming: jest.fn()
    },
    paymentMethods: {
      attach: jest.fn()
    },
    checkout: {
      sessions: {
        create: jest.fn()
      }
    },
    billingPortal: {
      sessions: {
        create: jest.fn()
      }
    },
    webhooks: {
      constructEvent: jest.fn()
    }
  }));
});

describe('Stripe Service', () => {
  beforeAll(async () => {
    await testDb.connect();
  });
  
  afterAll(async () => {
    await testDb.disconnect();
  });
  
  beforeEach(async () => {
    await testDb.clearDatabase();
    jest.clearAllMocks();
  });
  
  describe('createCustomer', () => {
    it('should create a Stripe customer', async () => {
      if (!stripeService.stripe) {
        console.log('Skipping Stripe tests - Stripe not configured');
        return;
      }
      
      const organization = await testDb.createTestOrganization({
        name: 'Test Org',
        email: 'billing@testorg.com'
      });
      
      const mockCustomer = {
        id: 'cus_test123',
        email: 'billing@testorg.com'
      };
      
      stripeService.stripe.customers.create.mockResolvedValue(mockCustomer);
      
      const customer = await stripeService.createCustomer(organization);
      
      expect(customer).toBeDefined();
      expect(customer.id).toBe('cus_test123');
      expect(stripeService.stripe.customers.create).toHaveBeenCalledWith(
        expect.objectContaining({
          email: 'billing@testorg.com',
          name: 'Test Org'
        })
      );
    });
  });
  
  describe('createSubscription', () => {
    it('should create a subscription with new customer', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization();
      
      const mockCustomer = { id: 'cus_new123' };
      const mockSubscription = {
        id: 'sub_test123',
        status: 'active',
        current_period_start: 1701388800,
        current_period_end: 1704067200,
        latest_invoice: {
          payment_intent: {
            client_secret: 'pi_secret_123'
          }
        }
      };
      
      stripeService.stripe.customers.create.mockResolvedValue(mockCustomer);
      stripeService.stripe.subscriptions.create.mockResolvedValue(mockSubscription);
      
      const result = await stripeService.createSubscription(
        organization._id,
        'price_test123'
      );
      
      expect(result.subscription.id).toBe('sub_test123');
      expect(result.clientSecret).toBe('pi_secret_123');
      
      // Verify organization was updated
      const updated = await Organization.findById(organization._id);
      expect(updated.subscription.stripeSubscriptionId).toBe('sub_test123');
      expect(updated.subscription.status).toBe('active');
    });
  });
  
  describe('updateSubscription', () => {
    it('should update subscription with new price', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization({
        subscription: {
          stripeSubscriptionId: 'sub_existing123',
          status: 'active'
        }
      });
      
      const mockExistingSub = {
        id: 'sub_existing123',
        items: {
          data: [{ id: 'si_item123' }]
        }
      };
      
      const mockUpdatedSub = {
        id: 'sub_existing123',
        status: 'active',
        current_period_start: 1701388800,
        current_period_end: 1704067200
      };
      
      stripeService.stripe.subscriptions.retrieve.mockResolvedValue(mockExistingSub);
      stripeService.stripe.subscriptions.update.mockResolvedValue(mockUpdatedSub);
      
      const result = await stripeService.updateSubscription(
        organization._id,
        'price_new123'
      );
      
      expect(result.id).toBe('sub_existing123');
      expect(stripeService.stripe.subscriptions.update).toHaveBeenCalledWith(
        'sub_existing123',
        expect.objectContaining({
          proration_behavior: 'create_prorations'
        })
      );
    });
    
    it('should throw error if no subscription exists', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization();
      
      await expect(
        stripeService.updateSubscription(organization._id, 'price_123')
      ).rejects.toThrow('No active subscription found');
    });
  });
  
  describe('cancelSubscription', () => {
    it('should cancel subscription immediately', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization({
        subscription: {
          stripeSubscriptionId: 'sub_cancel123',
          status: 'active'
        }
      });
      
      const mockCanceled = {
        id: 'sub_cancel123',
        status: 'canceled'
      };
      
      stripeService.stripe.subscriptions.cancel.mockResolvedValue(mockCanceled);
      
      await stripeService.cancelSubscription(organization._id, true);
      
      expect(stripeService.stripe.subscriptions.cancel).toHaveBeenCalledWith(
        'sub_cancel123'
      );
      
      const updated = await Organization.findById(organization._id);
      expect(updated.subscription.status).toBe('canceled');
    });
    
    it('should cancel subscription at period end', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization({
        subscription: {
          stripeSubscriptionId: 'sub_cancel456',
          status: 'active'
        }
      });
      
      const mockUpdated = {
        id: 'sub_cancel456',
        status: 'active',
        cancel_at_period_end: true
      };
      
      stripeService.stripe.subscriptions.update.mockResolvedValue(mockUpdated);
      
      await stripeService.cancelSubscription(organization._id, false);
      
      expect(stripeService.stripe.subscriptions.update).toHaveBeenCalledWith(
        'sub_cancel456',
        { cancel_at_period_end: true }
      );
      
      const updated = await Organization.findById(organization._id);
      expect(updated.subscription.cancelAtPeriodEnd).toBe(true);
    });
  });
  
  describe('getInvoices', () => {
    it('should retrieve customer invoices', async () => {
      if (!stripeService.stripe) return;
      
      const organization = await testDb.createTestOrganization({
        subscription: {
          stripeCustomerId: 'cus_invoices123'
        }
      });
      
      const mockInvoices = {
        data: [
          { id: 'in_1', amount_paid: 2999 },
          { id: 'in_2', amount_paid: 2999 }
        ]
      };
      
      stripeService.stripe.invoices.list.mockResolvedValue(mockInvoices);
      
      const invoices = await stripeService.getInvoices(organization._id, 10);
      
      expect(invoices).toHaveLength(2);
      expect(stripeService.stripe.invoices.list).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cus_invoices123',
          limit: 10
        })
      );
    });
  });
  
  describe('verifyWebhookSignature', () => {
    it('should verify valid webhook signature', () => {
      if (!stripeService.stripe) return;
      
      const mockEvent = { type: 'invoice.paid', id: 'evt_123' };
      stripeService.stripe.webhooks.constructEvent.mockReturnValue(mockEvent);
      
      const result = stripeService.verifyWebhookSignature(
        JSON.stringify({ test: 'data' }),
        'valid_signature'
      );
      
      expect(result).toEqual(mockEvent);
    });
    
    it('should throw error for invalid signature', () => {
      if (!stripeService.stripe) return;
      
      stripeService.stripe.webhooks.constructEvent.mockImplementation(() => {
        throw new Error('Invalid signature');
      });
      
      expect(() => {
        stripeService.verifyWebhookSignature('{}', 'invalid_sig');
      }).toThrow();
    });
  });
});
