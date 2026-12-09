using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;

if (args.Length == 0)
{
    Console.Error.WriteLine("usage: ooxml-validate <file.docx>...");
    return 2;
}

var failed = false;
foreach (var path in args)
{
    try
    {
        using var doc = WordprocessingDocument.Open(path, false);
        // Office2007 schema rejects w:tblLook attributes Word has written since Office 2010.
        var validator = new OpenXmlValidator(FileFormatVersions.Microsoft365);
        var errors = validator.Validate(doc).ToList();
        if (errors.Count == 0)
        {
            Console.WriteLine($"OK {path}");
            continue;
        }

        failed = true;
        Console.WriteLine($"FAIL {path} {errors.Count}");
        foreach (var error in errors.Take(40))
        {
            Console.WriteLine($"  {error.ErrorType}: {error.Description} [{error.Path?.XPath}]");
        }
    }
    catch (Exception ex)
    {
        failed = true;
        Console.WriteLine($"FAIL {path} {ex.GetType().Name}: {ex.Message}");
    }
}

return failed ? 1 : 0;
