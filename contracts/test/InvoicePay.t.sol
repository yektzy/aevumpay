// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {InvoicePay} from "../src/InvoicePay.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

/// @notice Unit tests for AevumPay's InvoicePay: the price lives on-chain, so `pay` takes no
///         amount argument and a dust payment can never mark an invoice as paid.
contract InvoicePayTest is Test {
    MockUSD8 token;
    InvoicePay invoicePay;
    address merchant = makeAddr("merchant");
    address buyer;
    uint256 buyerKey;
    address relayer = makeAddr("relayer");

    bytes32 constant INVOICE = keccak256("invoice-1");
    uint256 constant PRICE = 5e6; // 5 tUSD8
    bytes32 constant DESC = keccak256("Web design, milestone 1");

    function setUp() public {
        (buyer, buyerKey) = makeAddrAndKey("buyer");
        token = new MockUSD8();
        invoicePay = new InvoicePay(IERC20(address(token)));
        token.mint(buyer, 100e6);
        vm.prank(merchant);
        invoicePay.createInvoice(INVOICE, PRICE, 0, DESC);
    }

    // ---------- createInvoice ----------

    function test_create_storesInvoice() public view {
        InvoicePay.Invoice memory inv = invoicePay.invoiceOf(INVOICE);
        assertEq(inv.merchant, merchant);
        assertEq(inv.amount, PRICE);
        assertEq(inv.dueAt, 0);
        assertEq(inv.descriptionHash, DESC);
        assertFalse(invoicePay.isPaid(INVOICE));
        assertFalse(invoicePay.isFullyPaid(INVOICE));
    }

    function test_create_revertsOnDuplicate() public {
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvoiceExists.selector, INVOICE));
        invoicePay.createInvoice(INVOICE, PRICE, 0, DESC);
    }

    function test_create_revertsOnZeroAmount() public {
        vm.prank(merchant);
        vm.expectRevert(InvoicePay.ZeroAmount.selector);
        invoicePay.createInvoice(keccak256("invoice-2"), 0, 0, DESC);
    }

    function test_create_revertsOnPastDueDate() public {
        vm.warp(10_000); // forge starts at timestamp 1, so `timestamp - 1` would be 0 (= no expiry)
        vm.prank(merchant);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvoiceExpired.selector, keccak256("invoice-3")));
        invoicePay.createInvoice(keccak256("invoice-3"), PRICE, uint64(block.timestamp - 1), DESC);
    }

    function test_constructor_rejectsZeroToken() public {
        vm.expectRevert(InvoicePay.ZeroAddress.selector);
        new InvoicePay(IERC20(address(0)));
    }

    // ---------- pay (approve + call, exact amount by construction) ----------

    function test_pay_movesExactAmountAndRecords() public {
        vm.startPrank(buyer);
        token.approve(address(invoicePay), 100e6); // approves MORE than the invoice
        vm.expectEmit(true, true, false, true, address(invoicePay));
        emit InvoicePay.Paid(INVOICE, buyer, PRICE);
        invoicePay.pay(INVOICE);
        vm.stopPrank();

        assertEq(token.balanceOf(merchant), PRICE, "merchant gets exactly the invoice amount");
        assertEq(token.balanceOf(address(invoicePay)), 0);
        assertTrue(invoicePay.isPaid(INVOICE));
        assertTrue(invoicePay.isFullyPaid(INVOICE), "recorded amount must equal invoice amount");
        InvoicePay.Payment memory p = invoicePay.paymentOf(INVOICE);
        assertEq(p.payer, buyer);
        assertEq(p.amount, PRICE);
        assertEq(p.paidAt, block.timestamp);
    }

    function test_pay_revertsOnSecondPayment() public {
        vm.startPrank(buyer);
        token.approve(address(invoicePay), 2 * PRICE);
        invoicePay.pay(INVOICE);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AlreadyPaid.selector, INVOICE));
        invoicePay.pay(INVOICE);
        vm.stopPrank();
    }

    function test_pay_revertsOnUnknownInvoice() public {
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvoiceNotFound.selector, keccak256("nope")));
        invoicePay.pay(keccak256("nope"));
    }

    function test_pay_revertsWithoutApproval() public {
        vm.prank(buyer);
        vm.expectRevert();
        invoicePay.pay(INVOICE);
        assertFalse(invoicePay.isPaid(INVOICE));
    }

    function test_pay_revertsAfterDueDate() public {
        bytes32 id = keccak256("invoice-due");
        vm.prank(merchant);
        invoicePay.createInvoice(id, PRICE, uint64(block.timestamp + 1 hours), DESC);
        vm.warp(block.timestamp + 2 hours);
        vm.startPrank(buyer);
        token.approve(address(invoicePay), PRICE);
        vm.expectRevert(abi.encodeWithSelector(InvoicePay.InvoiceExpired.selector, id));
        invoicePay.pay(id);
        vm.stopPrank();
    }

    // ---------- payWithAuthorization (EIP-3009, gasless for the buyer) ----------

    function _sign(bytes32 invoiceId, uint256 value, uint256 validBefore)
        internal
        view
        returns (uint8 v, bytes32 r, bytes32 s)
    {
        Signing.Auth memory a = Signing.Auth({
            from: buyer,
            to: address(invoicePay),
            value: value,
            validAfter: 0,
            validBefore: validBefore,
            nonce: invoicePay.authorizationNonce(invoiceId)
        });
        return Signing.signReceive(vm, buyerKey, token.DOMAIN_SEPARATOR(), a);
    }

    function test_payWithAuthorization_relayerSubmits() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INVOICE, PRICE, deadline);

        vm.prank(relayer); // the buyer never sends a transaction
        invoicePay.payWithAuthorization(INVOICE, buyer, 0, deadline, v, r, s);

        assertEq(token.balanceOf(merchant), PRICE);
        assertEq(token.balanceOf(buyer), 95e6);
        assertTrue(invoicePay.isFullyPaid(INVOICE));
    }

    function test_payWithAuthorization_signatureIsBoundToInvoice() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INVOICE, PRICE, deadline);

        // Same signature, different invoice id: the nonce no longer matches, so it fails.
        bytes32 other = keccak256("invoice-2");
        vm.prank(merchant);
        invoicePay.createInvoice(other, PRICE, 0, DESC);
        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        invoicePay.payWithAuthorization(other, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_cannotChangeAmount() public {
        // The amount comes from the invoice, never from the caller: signing a different
        // value than the invoice amount must fail at the token (nonce/value mismatch).
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INVOICE, PRICE + 1, deadline);

        vm.prank(relayer);
        vm.expectRevert(MockUSD8.InvalidSignature.selector);
        invoicePay.payWithAuthorization(INVOICE, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_expired() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INVOICE, PRICE, deadline);
        vm.warp(deadline);

        vm.expectRevert(MockUSD8.AuthorizationExpired.selector);
        invoicePay.payWithAuthorization(INVOICE, buyer, 0, deadline, v, r, s);
    }

    function test_payWithAuthorization_noReplay() public {
        uint256 deadline = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _sign(INVOICE, PRICE, deadline);
        invoicePay.payWithAuthorization(INVOICE, buyer, 0, deadline, v, r, s);

        vm.expectRevert(abi.encodeWithSelector(InvoicePay.AlreadyPaid.selector, INVOICE));
        invoicePay.payWithAuthorization(INVOICE, buyer, 0, deadline, v, r, s);
    }

    function testFuzz_createAndPay(bytes32 invoiceId, uint256 amount) public {
        vm.assume(invoiceId != INVOICE);
        amount = bound(amount, 1, 100e6);
        vm.prank(merchant);
        invoicePay.createInvoice(invoiceId, amount, 0, DESC);
        vm.startPrank(buyer);
        token.approve(address(invoicePay), amount);
        invoicePay.pay(invoiceId);
        vm.stopPrank();
        assertEq(token.balanceOf(merchant), amount);
        assertTrue(invoicePay.isFullyPaid(invoiceId));
    }
}
