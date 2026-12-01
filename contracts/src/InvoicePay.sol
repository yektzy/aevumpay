// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title InvoicePay — AevumPay
/// @notice Stablecoin invoices on QDay Aevum testnet. A merchant creates an invoice with a
///         fixed amount; the buyer pays exactly that amount, in tUSD8, either with an
///         approve + pay (standard) or with an off-chain EIP-3009 signature the relayer
///         submits (gasless for the buyer).
/// @dev This contract fixes the starter kit Checkout's known weakness on-chain: the price
///      is part of the invoice, so there is no amount for a caller to choose. `pay` takes
///      NO amount argument — it always pulls exactly `invoice.amount`. A dust payment
///      cannot mark an invoice as paid, and a front-runner cannot claim it for 1 wei.
///      The app must still verify `paymentOf(id).amount == invoiceOf(id).amount` before
///      treating an invoice as settled (see `isFullyPaid`).
contract InvoicePay {
    using SafeERC20 for IERC20;

    struct Invoice {
        address merchant;
        uint256 amount;
        uint64 dueAt; // 0 = no expiry
        uint64 createdAt;
        bytes32 descriptionHash;
    }

    struct Payment {
        address payer;
        uint64 paidAt;
        uint256 amount;
    }

    IERC20 public immutable token;

    mapping(bytes32 invoiceId => Invoice) private _invoices;
    mapping(bytes32 invoiceId => Payment) private _payments;

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed merchant, uint256 amount, uint64 dueAt, bytes32 descriptionHash
    );
    event Paid(bytes32 indexed invoiceId, address indexed payer, uint256 amount);

    error ZeroAmount();
    error ZeroAddress();
    error InvoiceExists(bytes32 invoiceId);
    error InvoiceNotFound(bytes32 invoiceId);
    error AlreadyPaid(bytes32 invoiceId);
    error InvoiceExpired(bytes32 invoiceId);

    constructor(IERC20 token_) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
    }

    /// @notice Create an invoice. `invoiceId` must be unguessable (the app uses random
    ///         32 bytes) so nobody can claim it before the real merchant.
    function createInvoice(bytes32 invoiceId, uint256 amount, uint64 dueAt, bytes32 descriptionHash)
        external
    {
        if (amount == 0) revert ZeroAmount();
        if (_invoices[invoiceId].merchant != address(0)) revert InvoiceExists(invoiceId);
        if (dueAt != 0 && dueAt <= block.timestamp) revert InvoiceExpired(invoiceId);
        _invoices[invoiceId] = Invoice({
            merchant: msg.sender,
            amount: amount,
            dueAt: dueAt,
            createdAt: uint64(block.timestamp),
            descriptionHash: descriptionHash
        });
        emit InvoiceCreated(invoiceId, msg.sender, amount, dueAt, descriptionHash);
    }

    /// @notice Pay `invoiceId` in full. Pulls exactly the invoice amount from the caller
    ///         to the invoice's merchant. No amount argument: a partial or dust payment
    ///         is impossible by construction.
    function pay(bytes32 invoiceId) external {
        Invoice memory inv = _invoice(invoiceId);
        _record(invoiceId, msg.sender, inv.amount);
        token.safeTransferFrom(msg.sender, inv.merchant, inv.amount);
    }

    /// @notice Gasless payment: the buyer signs an EIP-3009 `ReceiveWithAuthorization`
    ///         off-chain and anyone (the app's relayer, the merchant, an AI agent)
    ///         submits it. The buyer needs no native gas.
    /// @dev The signed nonce must be `authorizationNonce(invoiceId)`. That ties the
    ///      signature to this invoice, so a relayer can't reuse it to mark a different
    ///      invoice as paid. `to` in the signed message must be this contract.
    function payWithAuthorization(
        bytes32 invoiceId,
        address from,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external {
        Invoice memory inv = _invoice(invoiceId);
        _record(invoiceId, from, inv.amount);
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), inv.amount, validAfter, validBefore, authorizationNonce(invoiceId), v, r, s
        );
        token.safeTransfer(inv.merchant, inv.amount);
    }

    /// @notice The EIP-3009 nonce a buyer must sign to pay `invoiceId` through this contract.
    function authorizationNonce(bytes32 invoiceId) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), invoiceId));
    }

    function invoiceOf(bytes32 invoiceId) external view returns (Invoice memory) {
        return _invoices[invoiceId];
    }

    function paymentOf(bytes32 invoiceId) external view returns (Payment memory) {
        return _payments[invoiceId];
    }

    function isPaid(bytes32 invoiceId) external view returns (bool) {
        return _payments[invoiceId].payer != address(0);
    }

    /// @notice True only when the recorded payment exists AND its amount equals the
    ///         invoice amount. The app and the agent check THIS, never `isPaid` alone.
    function isFullyPaid(bytes32 invoiceId) external view returns (bool) {
        Invoice memory inv = _invoices[invoiceId];
        Payment memory p = _payments[invoiceId];
        return p.payer != address(0) && p.amount == inv.amount;
    }

    function _invoice(bytes32 invoiceId) private view returns (Invoice memory inv) {
        inv = _invoices[invoiceId];
        if (inv.merchant == address(0)) revert InvoiceNotFound(invoiceId);
    }

    function _record(bytes32 invoiceId, address payer, uint256 amount) private {
        if (_payments[invoiceId].payer != address(0)) revert AlreadyPaid(invoiceId);
        Invoice memory inv = _invoices[invoiceId];
        if (inv.dueAt != 0 && block.timestamp > inv.dueAt) revert InvoiceExpired(invoiceId);
        _payments[invoiceId] = Payment({payer: payer, paidAt: uint64(block.timestamp), amount: amount});
        emit Paid(invoiceId, payer, amount);
    }
}
