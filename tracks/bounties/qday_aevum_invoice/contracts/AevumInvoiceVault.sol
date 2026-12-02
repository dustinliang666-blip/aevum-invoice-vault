// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

contract AevumInvoiceVault {
    error ZeroAddress();
    error ZeroAmount();
    error ZeroIdempotencyKey();
    error InvoiceExists();
    error InvoiceNotFound();
    error InvoiceNotOpen();
    error InvoiceExpired();
    error UnauthorizedCaller();
    error AlreadyPaid();
    error DuplicateIdempotencyKey();
    error TransferFailed();
    error FeeOnTransferUnsupported();

    enum Status { NONE, OPEN, PAID, CANCELLED }

    struct Invoice {
        address creator;
        address payee;
        address payer;
        uint256 amountMicroUsd8;
        uint64 expiresAt;
        bytes32 memoHash;
        Status status;
    }

    struct Receipt {
        bytes32 receiptHash;
        bytes32 idempotencyKey;
        address payer;
        address payee;
        uint256 amountMicroUsd8;
        uint256 paidAt;
    }

    event InvoiceCreated(
        bytes32 indexed invoiceId, address indexed creator, address indexed payee,
        address payer, uint256 amountMicroUsd8, uint64 expiresAt, bytes32 memoHash
    );
    event InvoicePaid(
        bytes32 indexed invoiceId, bytes32 indexed idempotencyKey, address indexed payer,
        address payee, uint256 amountMicroUsd8, uint256 paidAt
    );
    event InvoiceCancelled(bytes32 indexed invoiceId);

    IERC20 public immutable tUSD8;
    mapping(bytes32 => Invoice) private invoices;
    mapping(bytes32 => Receipt) private receipts;
    mapping(bytes32 => bool) public usedIdempotencyKeys;

    constructor(address token) {
        if (token == address(0)) revert ZeroAddress();
        tUSD8 = IERC20(token);
    }

    function createInvoice(
        bytes32 invoiceId, address payee, address payer, uint256 amountMicroUsd8,
        uint64 expiresAt, bytes32 memoHash
    ) external {
        if (payee == address(0)) revert ZeroAddress();
        if (amountMicroUsd8 == 0) revert ZeroAmount();
        if (invoices[invoiceId].status != Status.NONE) revert InvoiceExists();
        if (expiresAt != 0 && expiresAt <= block.timestamp) revert InvoiceExpired();

        invoices[invoiceId] = Invoice(msg.sender, payee, payer, amountMicroUsd8, expiresAt, memoHash, Status.OPEN);
        emit InvoiceCreated(invoiceId, msg.sender, payee, payer, amountMicroUsd8, expiresAt, memoHash);
    }

    function payInvoice(bytes32 invoiceId, bytes32 idempotencyKey) external {
        Invoice storage invoice = _getInvoice(invoiceId);
        if (invoice.status == Status.PAID) revert AlreadyPaid();
        if (invoice.status != Status.OPEN) revert InvoiceNotOpen();
        if (idempotencyKey == bytes32(0)) revert ZeroIdempotencyKey();
        if (usedIdempotencyKeys[idempotencyKey]) revert DuplicateIdempotencyKey();
        if (invoice.expiresAt != 0 && invoice.expiresAt <= block.timestamp) revert InvoiceExpired();
        if (invoice.payer != address(0) && invoice.payer != msg.sender) revert UnauthorizedCaller();

        invoice.status = Status.PAID;
        usedIdempotencyKeys[idempotencyKey] = true;

        address payee = invoice.payee;
        uint256 amount = invoice.amountMicroUsd8;
        _transferExact(msg.sender, payee, amount);

        uint256 paidAt = block.timestamp;
        bytes32 receiptHash = keccak256(abi.encodePacked(
            block.chainid, address(this), invoiceId, idempotencyKey, msg.sender, payee, amount, paidAt
        ));
        receipts[invoiceId] = Receipt(receiptHash, idempotencyKey, msg.sender, payee, amount, paidAt);
        emit InvoicePaid(invoiceId, idempotencyKey, msg.sender, payee, amount, paidAt);
    }

    function _transferExact(address payer, address payee, uint256 amount) private {
        uint256 balanceBefore = tUSD8.balanceOf(payee);
        (bool success, bytes memory result) = address(tUSD8).call(
            abi.encodeCall(IERC20.transferFrom, (payer, payee, amount))
        );
        if (!success || (result.length != 0 && (result.length != 32 || abi.decode(result, (uint256)) != 1))) {
            revert TransferFailed();
        }
        uint256 balanceAfter = tUSD8.balanceOf(payee);
        if (balanceAfter < balanceBefore || balanceAfter - balanceBefore != amount) {
            revert FeeOnTransferUnsupported();
        }
    }

    function cancelInvoice(bytes32 invoiceId) external {
        Invoice storage invoice = _getInvoice(invoiceId);
        if (invoice.status != Status.OPEN) revert InvoiceNotOpen();
        if (msg.sender != invoice.creator && msg.sender != invoice.payee) revert UnauthorizedCaller();

        invoice.status = Status.CANCELLED;
        emit InvoiceCancelled(invoiceId);
    }

    function getInvoice(bytes32 invoiceId) external view returns (Invoice memory) {
        return _getInvoice(invoiceId);
    }

    function getReceipt(bytes32 invoiceId) external view returns (Receipt memory) {
        _getInvoice(invoiceId);
        return receipts[invoiceId];
    }

    function _getInvoice(bytes32 invoiceId) private view returns (Invoice storage invoice) {
        invoice = invoices[invoiceId];
        if (invoice.status == Status.NONE) revert InvoiceNotFound();
    }
}
