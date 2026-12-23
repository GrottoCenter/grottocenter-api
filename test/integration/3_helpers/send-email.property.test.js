/* eslint-disable func-names */
const should = require('should');
const fc = require('fast-check');
const sinon = require('sinon');
const ejs = require('ejs');

/**
 * Feature: ses-suppression-polling
 * Property 1: SES v2 email param construction preserves content
 *
 * For any valid email inputs (recipient address, subject string, HTML body,
 * allowResponse flag), the send-email helper SHALL construct SES v2 params
 * where Content.Simple.Subject.Data contains the subject,
 * Content.Simple.Body.Html.Data contains the HTML body,
 * Destination.ToAddresses contains the recipient, and FromEmailAddress
 * contains the correct sender address — with no v1 fields present.
 *
 * Validates: Requirements 1.4, 1.5
 */
describe('send-email helper - Property 1: SES v2 email param construction preserves content', () => {
  let FROM_ADDRESS;
  let INTERNAL_ADDRESS;
  let awsSesCli;
  let sendStub;
  let renderFileStub;

  before(() => {
    // Sails re-requires modules when it lifts, so neither a top-level require
    // nor a fresh one returns the SES client the helper captured. Stub the
    // instance the helper module itself loaded.
    const helperModule =
      require.cache[require.resolve('../../../api/helpers/send-email')];
    const awsSesModule = helperModule.children.find(
      (m) => m.id === require.resolve('../../../config/awsSes')
    );
    should.exist(awsSesModule, 'send-email helper must load config/awsSes');
    ({ awsSesCli } = awsSesModule.exports);
    FROM_ADDRESS = sails.config.custom.fromEmailAddress;
    INTERNAL_ADDRESS = sails.config.custom.internalEmailAddress;
  });

  beforeEach(() => {
    sendStub = sinon.stub(awsSesCli, 'send').resolves({});
    sinon.stub(awsSesCli, 'areAwsCredentialsSet').resolves(true);
    renderFileStub = sinon.stub(ejs, 'renderFile');
  });

  afterEach(() => {
    sinon.restore();
  });

  // Arbitrary for a simple email-like string
  const emailArb = fc
    .tuple(
      fc.stringMatching(/^[a-z0-9]{1,10}$/),
      fc.stringMatching(/^[a-z0-9]{1,10}$/)
    )
    .map(([local, domain]) => `${local}@${domain}.com`);

  // The helper translates the subject with i18n-2, so the subject is a locale
  // key, never free text. i18n-2 reads a dot as a nested-key separator and
  // caches unknown keys in memory, so "4" followed by "4.x" translates to
  // "x". Real subjects are fixed keys without dots; generate subjects that
  // cannot be a key and contain no dot, so they come back untranslated.
  const subjectArb = fc
    .string({ minLength: 1, maxLength: 100 })
    .map((s) => `prop-test ${s.replaceAll('.', '_')}`);
  const htmlBodyArb = fc.string({ minLength: 1, maxLength: 500 });
  const allowResponseArb = fc.boolean();

  it('should construct v2 params that preserve all input content', async function () {
    this.timeout(30000);

    await fc.assert(
      fc.property(
        emailArb,
        subjectArb,
        htmlBodyArb,
        allowResponseArb,
        async (recipientEmail, subject, htmlBody, allowResponse) => {
          sendStub.resetHistory();
          renderFileStub.resolves(htmlBody);

          await sails.helpers.sendEmail.with({
            recipientEmail,
            emailSubject: subject,
            viewName: 'forgotPassword',
            allowResponse,
          });

          should(sendStub.calledOnce).be.true(
            'awsSesCli.send should be called exactly once'
          );

          const command = sendStub.firstCall.args[0];
          // Compare by name: under the parallel runner the helper can hold
          // another copy of the SDK module, so instanceOf is unreliable.
          should(command.constructor.name).equal('SendEmailCommand');

          const params = command.input;

          // Verify v2 structure is used (no v1 fields)
          should(params).have.propertyByPath(
            'Content',
            'Simple',
            'Subject',
            'Data'
          );
          should(params).have.propertyByPath(
            'Content',
            'Simple',
            'Body',
            'Html',
            'Data'
          );
          should(params).have.property('FromEmailAddress');
          should(params).not.have.property('Source');
          should(params).not.have.property('Message');
          should(params).not.have.property('ReplyToAddresses');

          // Verify content preservation
          const expectedSubject = `Grottocenter - ${subject}`;
          should(params.Content.Simple.Subject.Data).equal(expectedSubject);
          should(params.Content.Simple.Body.Html.Data).equal(htmlBody);
          should(params.Destination.ToAddresses).deepEqual([recipientEmail]);

          // Verify correct sender based on allowResponse flag
          const expectedFrom = allowResponse ? INTERNAL_ADDRESS : FROM_ADDRESS;
          should(params.FromEmailAddress).equal(expectedFrom);
        }
      ),
      { numRuns: 100 }
    );
  });
});
