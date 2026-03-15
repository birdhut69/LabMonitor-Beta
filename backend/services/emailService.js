const nodemailer = require('nodemailer');
const logger = require('../utils/logger');

/**
 * Escape HTML special characters to prevent XSS in email templates
 */
function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

/**
 * Email Service - Send transactional emails for LabMonitor
 * Supports both Nodemailer (SMTP) and SendGrid
 */
class EmailService {
  constructor() {
    this.transporter = null;
    this.from = process.env.EMAIL_FROM || 'noreply@labmonitor.app';
    this.provider = process.env.EMAIL_PROVIDER || 'smtp'; // 'smtp' or 'sendgrid'
    this.initialized = false;
    this.initialize();
  }

  /**
   * Initialize email transporter
   */
  initialize() {
    try {
      if (this.provider === 'sendgrid') {
        // SendGrid setup
        const sgMail = require('@sendgrid/mail');
        const apiKey = process.env.SENDGRID_API_KEY;
        
        if (!apiKey) {
          logger.warn('SendGrid API key not configured. Email sending disabled.');
          return;
        }
        
        sgMail.setApiKey(apiKey);
        this.transporter = sgMail;
        this.initialized = true;
        logger.info('Email service initialized with SendGrid');
      } else {
        // SMTP setup (default)
        const config = {
          host: process.env.SMTP_HOST || 'smtp.gmail.com',
          port: parseInt(process.env.SMTP_PORT || '587', 10),
          secure: process.env.SMTP_SECURE === 'true', // true for 465, false for other ports
          auth: {
            user: process.env.SMTP_USER,
            pass: process.env.SMTP_PASS
          }
        };

        if (!config.auth.user || !config.auth.pass) {
          logger.warn('SMTP credentials not configured. Email sending disabled.');
          return;
        }

        this.transporter = nodemailer.createTransport(config);
        this.initialized = true;
        logger.info('Email service initialized with SMTP');
      }
    } catch (error) {
      logger.error({ error }, 'Failed to initialize email service');
    }
  }

  /**
   * Send email
   * @param {Object} options - Email options
   */
  async send({ to, subject, html, text }) {
    if (!this.initialized) {
      logger.warn('Email service not initialized. Skipping email send.');
      return { success: false, error: 'Email service not configured' };
    }

    try {
      const mailOptions = {
        from: this.from,
        to,
        subject,
        html,
        text: text || html.replace(/<[^>]*>/g, '') // Strip HTML for text version
      };

      if (this.provider === 'sendgrid') {
        await this.transporter.send(mailOptions);
      } else {
        await this.transporter.sendMail(mailOptions);
      }

      logger.info({ to, subject }, 'Email sent successfully');
      return { success: true };
    } catch (error) {
      logger.error({ error, to, subject }, 'Failed to send email');
      return { success: false, error: error.message };
    }
  }

  /**
   * Send email with Bull queue retry (falls back to direct send if Redis unavailable)
   */
  async sendWithRetry({ to, subject, html, text, maxRetries = 3 }) {
    try {
      const { getQueue } = require('./queueService');
      const emailQueue = getQueue('email-delivery');
      await emailQueue.add(
        { to, subject, html, text },
        {
          attempts: maxRetries,
          backoff: { type: 'exponential', delay: 30000 },
          removeOnComplete: 100,
          removeOnFail: 500,
        }
      );
      logger.info({ to, subject }, 'Email queued for delivery');
      return { success: true, queued: true };
    } catch (queueError) {
      logger.warn('Email queue unavailable, sending directly');
      return this.send({ to, subject, html, text });
    }
  }

  /**
   * Send password reset email
   */
  async sendPasswordReset(email, resetToken, userName = '') {
    const resetUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password?token=${resetToken}`;
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
          .warning { background: #fff3cd; border-left: 4px solid #ffc107; padding: 15px; margin: 20px 0; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🔐 LabMonitor Password Reset</h1>
          </div>
          <div class="content">
            <p>Hi ${escapeHtml(userName) || 'there'},</p>
            <p>We received a request to reset your password for your LabMonitor account.</p>
            <p>Click the button below to reset your password:</p>
            <center>
              <a href="${resetUrl}" class="button">Reset Password</a>
            </center>
            <p>Or copy and paste this link into your browser:</p>
            <p style="word-break: break-all; color: #667eea;">${resetUrl}</p>
            <div class="warning">
              <strong>⚠️ Security Notice:</strong>
              <ul>
                <li>This link will expire in 1 hour</li>
                <li>If you didn't request this, please ignore this email</li>
                <li>Never share this link with anyone</li>
              </ul>
            </div>
            <p>If you have any questions, contact our support team.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
            <p>This is an automated email. Please do not reply.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: 'Reset Your Lockstep Password',
      html
    });
  }

  /**
   * Send welcome email to new user
   */
  async sendWelcome(email, userName, organizationName) {
    const loginUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/login`;
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .feature { background: white; padding: 15px; margin: 10px 0; border-radius: 5px; border-left: 4px solid #667eea; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🎉 Welcome to LabMonitor!</h1>
          </div>
          <div class="content">
            <p>Hi ${escapeHtml(userName)},</p>
            <p>Welcome to <strong>${organizationName}</strong> on Lockstep! Your account has been created successfully.</p>
            <p>Lockstep is your complete lab management solution with powerful features:</p>
            <div class="feature">📊 <strong>Real-time Monitoring</strong> - Track device health and performance</div>
            <div class="feature">🎮 <strong>Remote Control</strong> - Manage devices from anywhere</div>
            <div class="feature">📺 <strong>Screen Broadcasting</strong> - Share your screen with students</div>
            <div class="feature">🎓 <strong>Exam Mode</strong> - Create secure testing environments</div>
            <center>
              <a href="${loginUrl}" class="button">Login to Dashboard</a>
            </center>
            <p>Need help getting started? Check out our documentation or contact support.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: 'Welcome to Lockstep!',
      html
    });
  }

  /**
   * Send trial expiration warning
   */
  async sendTrialExpirationWarning(email, organizationName, daysRemaining) {
    const upgradeUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/billing/upgrade`;
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #ff9800; color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .warning { background: #fff3cd; border-left: 4px solid #ffc107; padding: 15px; margin: 20px 0; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>⏰ Your Trial is Ending Soon</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p>Your Lockstep trial for <strong>${organizationName}</strong> will expire in <strong>${daysRemaining} day${daysRemaining !== 1 ? 's' : ''}</strong>.</p>
            <div class="warning">
              <strong>What happens when your trial ends?</strong>
              <ul>
                <li>Access to premium features will be restricted</li>
                <li>Device monitoring will be limited</li>
                <li>Historical data will be retained</li>
              </ul>
            </div>
            <p>Continue enjoying all features by upgrading to a paid plan:</p>
            <center>
              <a href="${upgradeUrl}" class="button">Upgrade Now</a>
            </center>
            <p>Questions? Our team is here to help!</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Your Lockstep Trial Expires in ${daysRemaining} Day${daysRemaining !== 1 ? 's' : ''}`,
      html
    });
  }

  /**
   * Send invoice email
   */
  async sendInvoice(email, organizationName, invoiceUrl, amount, dueDate) {
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .invoice { background: white; padding: 20px; margin: 20px 0; border-radius: 5px; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>💳 Invoice from Lockstep</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p>Thank you for using Lockstep! Here's your latest invoice for <strong>${organizationName}</strong>.</p>
            <div class="invoice">
              <p><strong>Amount Due:</strong> $${amount}</p>
              <p><strong>Due Date:</strong> ${new Date(dueDate).toLocaleDateString()}</p>
            </div>
            <center>
              <a href="${invoiceUrl}" class="button">View Invoice</a>
            </center>
            <p>Payment will be automatically charged to your payment method on file.</p>
            <p>Questions about this invoice? Contact our billing team.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Invoice from Lockstep - $${amount} Due`,
      html
    });
  }

  /**
   * Send payment receipt email
   */
  async sendPaymentReceipt(email, organizationName, amount, invoiceUrl) {
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: linear-gradient(135deg, #4caf50 0%, #45a049 100%); color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .receipt { background: white; padding: 20px; margin: 20px 0; border-radius: 5px; border-left: 4px solid #4caf50; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>✅ Payment Received</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p>Thank you for your payment! We've successfully received your payment for <strong>${organizationName}</strong>.</p>
            <div class="receipt">
              <p><strong>Amount Paid:</strong> $${(amount / 100).toFixed(2)}</p>
              <p><strong>Date:</strong> ${new Date().toLocaleDateString()}</p>
              <p><strong>Status:</strong> ✓ Paid</p>
            </div>
            ${invoiceUrl ? `<center><a href="${invoiceUrl}" class="button">View Receipt</a></center>` : ''}
            <p>Your subscription is active and all features are available.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Payment Receipt - Lockstep`,
      html
    });
  }

  /**
   * Send payment failure notification
   */
  async sendPaymentFailed(email, organizationName, amount, retryDate) {
    const billingUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/billing`;
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #f44336; color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .warning { background: #ffebee; border-left: 4px solid #f44336; padding: 15px; margin: 20px 0; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>⚠️ Payment Failed</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p>We were unable to process your payment of <strong>$${(amount / 100).toFixed(2)}</strong> for <strong>${organizationName}</strong>.</p>
            <div class="warning">
              <strong>What you need to do:</strong>
              <ul>
                <li>Check that your payment method is up to date</li>
                <li>Ensure sufficient funds are available</li>
                <li>Update your billing information if needed</li>
              </ul>
              ${retryDate ? `<p>We'll automatically retry on <strong>${new Date(retryDate).toLocaleDateString()}</strong>.</p>` : ''}
            </div>
            <center>
              <a href="${billingUrl}" class="button">Update Payment Method</a>
            </center>
            <p>If you need assistance, please contact our billing support.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Action Required: Payment Failed - Lockstep`,
      html
    });
  }

  /**
   * Send trial ending notification
   */
  async sendTrialEnding(email, organizationName, endDate) {
    const upgradeUrl = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/billing/upgrade`;
    const daysRemaining = Math.ceil((new Date(endDate) - new Date()) / (1000 * 60 * 60 * 24));
    
    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: #ff9800; color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .button { display: inline-block; padding: 12px 30px; background: #667eea; color: white; text-decoration: none; border-radius: 5px; margin: 20px 0; }
          .countdown { background: white; padding: 20px; margin: 20px 0; border-radius: 5px; text-align: center; }
          .days { font-size: 48px; color: #ff9800; font-weight: bold; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>⏰ Your Trial is Ending</h1>
          </div>
          <div class="content">
            <p>Hi there,</p>
            <p>Your free trial for <strong>${organizationName}</strong> is coming to an end.</p>
            <div class="countdown">
              <p class="days">${daysRemaining}</p>
              <p>days remaining</p>
              <p>Trial ends: ${new Date(endDate).toLocaleDateString()}</p>
            </div>
            <p>Upgrade now to keep all your features:</p>
            <center>
              <a href="${upgradeUrl}" class="button">Upgrade to Premium</a>
            </center>
            <p>Don't lose access to your data and settings - upgrade today!</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Your Lockstep Trial Ends in ${daysRemaining} Days`,
      html
    });
  }

  /**
   * Send alert notification
   */
  async sendAlert(email, alertTitle, alertMessage, severity = 'warning') {
    const colors = {
      info: '#2196f3',
      warning: '#ff9800',
      error: '#f44336',
      critical: '#c62828'
    };

    const html = `
      <!DOCTYPE html>
      <html>
      <head>
        <style>
          body { font-family: Arial, sans-serif; line-height: 1.6; color: #333; }
          .container { max-width: 600px; margin: 0 auto; padding: 20px; }
          .header { background: ${colors[severity] || colors.warning}; color: white; padding: 30px; text-align: center; border-radius: 10px 10px 0 0; }
          .content { background: #f9f9f9; padding: 30px; border-radius: 0 0 10px 10px; }
          .alert { background: white; padding: 20px; margin: 20px 0; border-radius: 5px; border-left: 4px solid ${colors[severity] || colors.warning}; }
          .footer { text-align: center; margin-top: 20px; color: #666; font-size: 12px; }
        </style>
      </head>
      <body>
        <div class="container">
          <div class="header">
            <h1>🚨 ${alertTitle}</h1>
          </div>
          <div class="content">
            <div class="alert">
              <p>${alertMessage}</p>
              <p><small><strong>Time:</strong> ${new Date().toLocaleString()}</small></p>
            </div>
            <p>Login to your dashboard to review and take action.</p>
            <p>Best regards,<br><strong>Lockstep Team</strong></p>
          </div>
          <div class="footer">
            <p>&copy; ${new Date().getFullYear()} Lockstep. All rights reserved.</p>
            <p>Manage notification preferences in your account settings.</p>
          </div>
        </div>
      </body>
      </html>
    `;

    return this.send({
      to: email,
      subject: `Lockstep Alert: ${alertTitle}`,
      html
    });
  }
}

// Process queued emails when Redis is available
const emailService = new EmailService();

function initEmailQueueProcessor() {
  try {
    const { getQueue } = require('./queueService');
    const emailQueue = getQueue('email-delivery');
    emailQueue.process(async (job) => {
      const { to, subject, html, text } = job.data;
      const result = await emailService.send({ to, subject, html, text });
      if (!result.success) throw new Error(result.error || 'Email send failed');
      return result;
    });
    emailQueue.on('failed', (job, err) => {
      logger.error({ jobId: job.id, to: job.data.to, error: err.message, attempt: job.attemptsMade }, 'Email delivery failed');
    });
    logger.info('Email queue processor initialized');
  } catch (e) {
    logger.warn('Email queue processor not started (Redis unavailable)');
  }
}

// Start processor if email service is initialized
if (emailService.initialized) {
  initEmailQueueProcessor();
}

module.exports = emailService;
